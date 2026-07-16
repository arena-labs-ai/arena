import { ECRClient, ImageNotFoundException } from '@aws-sdk/client-ecr';
import { LambdaClient } from '@aws-sdk/client-lambda';
import { S3Client } from '@aws-sdk/client-s3';
import { SFNClient } from '@aws-sdk/client-sfn';
import { describe, expect, it } from 'vitest';
import { z, ZodError } from 'zod';
import { type AwsClients, ecrImageExists, MalformedPayloadError, parseInternalPayload } from '../src/aws.js';

const ResultSchema = z.object({ ok: z.boolean() });

describe('parseInternalPayload', () => {
  it('returns the parsed value when the payload matches the schema', () => {
    expect(parseInternalPayload(ResultSchema, { ok: true }, 'lambda fn')).toEqual({ ok: true });
  });

  it('throws a MalformedPayloadError (not a ZodError) when an internal payload is off-schema', () => {
    // Must reach the 5xx sanitize branch (not the ZodError->400 arm) AND stay
    // distinguishable from a transient fetch failure for the score poller.
    const act = () => parseInternalPayload(ResultSchema, { wrong: 1 }, 's3://bucket/key');
    expect(act).toThrow(/Malformed payload from s3:\/\/bucket\/key/);
    let thrown: unknown;
    try {
      act();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(MalformedPayloadError);
    expect(thrown).not.toBeInstanceOf(ZodError);
  });
});

describe('ecrImageExists', () => {
  const imageUri = 'reg.example.com/ares/challenge:abc-123';
  // Real (never-sent) clients keep the fake honestly typed under the no-assertions lint rule.
  const clientsWhoseEcrSend = (send: () => Promise<unknown>): AwsClients => {
    const region = { region: 'us-east-1' };
    return {
      lambda: new LambdaClient(region),
      sfn: new SFNClient(region),
      s3: new S3Client(region),
      ecr: Object.assign(new ECRClient(region), { send }),
    };
  };

  it('returns true when DescribeImages resolves', async () => {
    await expect(
      ecrImageExists(
        clientsWhoseEcrSend(() => Promise.resolve({})),
        imageUri,
      ),
    ).resolves.toBe(true);
  });

  it('returns false when the image is gone', async () => {
    const notFound = new ImageNotFoundException({ message: 'gone', $metadata: {} });
    await expect(
      ecrImageExists(
        clientsWhoseEcrSend(() => Promise.reject(notFound)),
        imageUri,
      ),
    ).resolves.toBe(false);
  });

  it('propagates unexpected ECR errors', async () => {
    const throttled = new Error('throttled');
    await expect(
      ecrImageExists(
        clientsWhoseEcrSend(() => Promise.reject(throttled)),
        imageUri,
      ),
    ).rejects.toThrow('throttled');
  });

  it('rejects an unparseable URI without calling ECR', async () => {
    await expect(
      ecrImageExists(
        clientsWhoseEcrSend(() => Promise.resolve({})),
        'no-registry-or-tag',
      ),
    ).rejects.toThrow(/unparseable image URI/);
  });
});
