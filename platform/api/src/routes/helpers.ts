import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AuthContext } from '../auth.js';
import { type AwsClients, invokeLambda, LambdaInvocationError } from '../aws.js';
import type { LabPolicyDenial } from '../role-policy.js';

export const sendDenial = (reply: FastifyReply, denial: LabPolicyDenial | null): boolean => {
  if (!denial) return false;
  void reply.code(403).send(denial);
  return true;
};

export const LabIdParamSchema = z.object({ id: z.uuid() });
export const LabInstanceParamSchema = z.object({ id: z.uuid(), instanceId: z.uuid() });
// `:id` here is a report-score id, not a lab id — same uuid shape, clearer name.
export const ReportScoreIdParamSchema = z.object({ id: z.uuid() });

export const requireAuth = (request: FastifyRequest): AuthContext => {
  if (!request.auth) {
    // The pre-handler hook 401s before any handler runs, so this is unreachable
    // in production. Throwing keeps the type narrowing exhaustive.
    throw new Error('auth missing after hook');
  }
  return request.auth;
};

// Admin-only gate for handlers behind the authenticated route group. Returns
// the auth context, or sends a 403 and returns null (the handler should then
// `return reply` to signal it's handled).
export const requireAdmin = (request: FastifyRequest, reply: FastifyReply): AuthContext | null => {
  const auth = requireAuth(request);
  if (!auth.isAdmin) {
    void reply.code(403).send({ error: 'forbidden', message: 'Admin role required' });
    return null;
  }
  return auth;
};

type LambdaErrorMapping = { errorCode: string; logKey: string };

export const lambdaFailureResponse = (
  err: LambdaInvocationError,
  mapping: LambdaErrorMapping,
): { status: 502; clientBody: { error: string; message: string }; logFields: Record<string, string> } => ({
  status: 502,
  clientBody: {
    error: mapping.errorCode,
    message: 'Upstream service failed. Please retry, or contact support if the problem persists.',
  },
  logFields: { functionName: err.functionName, kind: err.kind, body: err.body },
});

export const invokeLambdaOr502 = async <T>(
  aws: AwsClients,
  request: FastifyRequest,
  reply: FastifyReply,
  functionName: string,
  payload: unknown,
  schema: z.ZodType<T>,
  mapping: LambdaErrorMapping,
): Promise<T | null> => {
  try {
    return await invokeLambda(aws, functionName, payload, schema);
  } catch (err) {
    if (err instanceof LambdaInvocationError) {
      const failure = lambdaFailureResponse(err, mapping);
      request.log.error(failure.logFields, mapping.logKey);
      void reply.code(failure.status).send(failure.clientBody);
      return null;
    }
    throw err;
  }
};
