import {
  DescribeImagesCommand,
  ECRClient,
  ImageNotFoundException,
  RepositoryNotFoundException,
} from '@aws-sdk/client-ecr';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { DescribeExecutionCommand, SFNClient } from '@aws-sdk/client-sfn';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { z } from 'zod';
import type { Config } from './config.js';

export type AwsClients = {
  lambda: LambdaClient;
  sfn: SFNClient;
  s3: S3Client;
  ecr: ECRClient;
};

export const createAwsClients = (config: Config): AwsClients => ({
  lambda: new LambdaClient({ region: config.awsRegion }),
  sfn: new SFNClient({ region: config.awsRegion }),
  s3: new S3Client({ region: config.awsRegion }),
  ecr: new ECRClient({ region: config.awsRegion }),
});

// `imageUri` is a full `<registry>/<repo>:<tag>` URI (labs.image_uri).
export const ecrImageExists = async (clients: AwsClients, imageUri: string): Promise<boolean> => {
  const match = /^[^/]+\/(?<repo>.+):(?<tag>[^:]+)$/.exec(imageUri);
  if (!match?.groups) {
    throw new Error(`unparseable image URI: ${imageUri}`);
  }
  try {
    await clients.ecr.send(
      new DescribeImagesCommand({
        repositoryName: match.groups.repo,
        imageIds: [{ imageTag: match.groups.tag }],
      }),
    );
    return true;
  } catch (err) {
    if (err instanceof ImageNotFoundException || err instanceof RepositoryNotFoundException) {
      return false;
    }
    throw err;
  }
};

export class LambdaInvocationError extends Error {
  readonly functionName: string;
  readonly kind: string;
  readonly body: string;
  constructor(functionName: string, kind: string, body: string) {
    super(`Lambda ${functionName} failed (${kind}): ${body}`);
    this.name = 'LambdaInvocationError';
    this.functionName = functionName;
    this.kind = kind;
    this.body = body;
  }
}

// A payload from an internal service (Lambda/S3) failed schema validation.
// Distinct from a request-input ZodError: the global error handler treats it as
// a sanitized 500 (no statusCode), and callers that must distinguish a
// permanently-malformed payload from a transient fetch failure match on it.
export class MalformedPayloadError extends Error {
  readonly source: string;
  constructor(source: string, detail: string) {
    super(`Malformed payload from ${source}: ${detail}`);
    this.name = 'MalformedPayloadError';
    this.source = source;
  }
}

// Parse a payload from an internal service (Lambda/S3), not client input. A
// schema mismatch is a backend fault, so throw a non-Zod error rather than
// letting the raw ZodError reach the global handler (which would misreport it
// as a client 400).
export const parseInternalPayload = <T>(schema: z.ZodType<T>, data: unknown, source: string): T => {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new MalformedPayloadError(source, result.error.message);
  }
  return result.data;
};

export const invokeLambda = async <T>(
  clients: AwsClients,
  functionName: string,
  payload: unknown,
  schema: z.ZodType<T>,
): Promise<T> => {
  const res = await clients.lambda.send(
    new InvokeCommand({
      FunctionName: functionName,
      InvocationType: 'RequestResponse',
      Payload: new TextEncoder().encode(JSON.stringify(payload)),
    }),
  );
  const body = res.Payload ? new TextDecoder().decode(res.Payload) : '';
  if (res.FunctionError) {
    throw new LambdaInvocationError(functionName, res.FunctionError, body);
  }
  const parsed: unknown = JSON.parse(body || '{}');
  return parseInternalPayload(schema, parsed, `lambda ${functionName}`);
};

// Presigned PUT so the browser uploads the report straight to S3 — the API is
// never an upload proxy, it only signs. The signer (api task role) must itself
// hold s3:PutObject on the key. ContentType is pinned into the signature, so
// the browser's PUT must send a matching Content-Type header.
export const generatePresignedUploadUrl = async (
  clients: AwsClients,
  bucket: string,
  key: string,
  contentType: string,
  expiresInSeconds = 900,
): Promise<string> => {
  const command = new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: contentType });
  return getSignedUrl(clients.s3, command, { expiresIn: expiresInSeconds });
};

// Presigned GET so the browser can <img src=…> straight from S3 — the bearer
// token the SPA sends to our API can't ride on an <img> request, and we don't
// want the API proxying image bytes. The signer (api task role) must hold
// s3:GetObject on the key.
export const generatePresignedDownloadUrl = async (
  clients: AwsClients,
  bucket: string,
  key: string,
  expiresInSeconds = 900,
): Promise<string> => {
  const command = new GetObjectCommand({ Bucket: bucket, Key: key });
  return getSignedUrl(clients.s3, command, { expiresIn: expiresInSeconds });
};

// List the object keys under a prefix (single page; verification screenshots are
// a handful per lab, well under the 1000-key page limit). Returns [] when the
// prefix is empty rather than throwing.
export const listKeys = async (clients: AwsClients, bucket: string, prefix: string): Promise<string[]> => {
  const res = await clients.s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix }));
  return (res.Contents ?? []).map(o => o.Key).filter((k): k is string => typeof k === 'string');
};

// Delete every object under a prefix (e.g. all of runs/<runId>/ when a lab is
// deleted: solution.md, screenshots/, manifest.json, the frontend tarball, the
// spec). Paginates the listing and batches deletes by the 1000-key API max.
// Returns the number of objects deleted.
export const deletePrefix = async (clients: AwsClients, bucket: string, prefix: string): Promise<number> => {
  let deleted = 0;
  let token: string | undefined;
  do {
    const listed = await clients.s3.send(
      new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }),
    );
    const keys = (listed.Contents ?? []).map(o => o.Key).filter((k): k is string => typeof k === 'string');
    if (keys.length > 0) {
      await clients.s3.send(
        new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: keys.map(Key => ({ Key })), Quiet: true } }),
      );
      deleted += keys.length;
    }
    token = listed.IsTruncated ? listed.NextContinuationToken : undefined;
  } while (token);
  return deleted;
};

export type SfnExecutionStatus = 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'TIMED_OUT' | 'ABORTED' | 'PENDING_REDRIVE';

export type SfnExecution = {
  status: SfnExecutionStatus;
  output: string | undefined;
  cause: string | undefined;
  error: string | undefined;
};

export const describeExecution = async (clients: AwsClients, executionArn: string): Promise<SfnExecution> => {
  const res = await clients.sfn.send(new DescribeExecutionCommand({ executionArn }));
  if (!res.status) {
    throw new Error(`SFN DescribeExecution returned no status for ${executionArn}`);
  }
  return {
    status: res.status,
    output: res.output,
    cause: res.cause,
    error: res.error,
  };
};

const isMissingObjectError = (err: unknown): boolean => {
  if (typeof err !== 'object' || err === null) return false;
  const name = 'name' in err && typeof err.name === 'string' ? err.name : '';
  return name === 'NotFound' || name === 'NoSuchKey' || name === '404';
};

const fetchAndParse = async <T>(clients: AwsClients, bucket: string, key: string, schema: z.ZodType<T>): Promise<T> => {
  const res = await clients.s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  if (!res.Body) {
    throw new Error(`s3 get returned no body for s3://${bucket}/${key}`);
  }
  const body = await res.Body.transformToString();
  const parsed: unknown = JSON.parse(body);
  return parseInternalPayload(schema, parsed, `s3://${bucket}/${key}`);
};

export const getJsonFromS3 = fetchAndParse;

// One-round-trip variant: returns null when the object is missing rather than
// requiring a HEAD-then-GET dance. Used by the poller to probe for tf-status.
export const getJsonFromS3IfExists = async <T>(
  clients: AwsClients,
  bucket: string,
  key: string,
  schema: z.ZodType<T>,
): Promise<T | null> => {
  try {
    return await fetchAndParse(clients, bucket, key, schema);
  } catch (err) {
    if (isMissingObjectError(err)) return null;
    throw err;
  }
};

// Raw-text variant (e.g. the generated solution.md markdown). Returns null when
// the object is missing rather than throwing.
export const getTextFromS3IfExists = async (
  clients: AwsClients,
  bucket: string,
  key: string,
): Promise<string | null> => {
  try {
    const res = await clients.s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    if (!res.Body) return null;
    return await res.Body.transformToString();
  } catch (err) {
    if (isMissingObjectError(err)) return null;
    throw err;
  }
};
