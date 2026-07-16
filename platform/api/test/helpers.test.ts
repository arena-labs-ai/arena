import { describe, expect, it } from 'vitest';
import { LambdaInvocationError } from '../src/aws.js';
import { lambdaFailureResponse } from '../src/routes/helpers.js';

const RAW_BODY = 'AccessDenied: arn:aws:iam::123456789012:role/lab on log-group /aws/lambda/spawn';

describe('lambdaFailureResponse error redaction', () => {
  it('keeps the raw body out of the client message but in the server log', () => {
    const err = new LambdaInvocationError('arena-spawn', 'FunctionError', RAW_BODY);
    const failure = lambdaFailureResponse(err, { errorCode: 'spawn_failed', logKey: 'spawn_invoke_failed' });

    expect(failure.status).toBe(502);
    const clientMessage = JSON.stringify(failure.clientBody);
    expect(clientMessage).not.toContain('123456789012');
    expect(clientMessage).not.toContain('arn:aws:');
    expect(clientMessage).not.toContain('log-group');
    expect(failure.clientBody.error).toBe('spawn_failed');
    expect(failure.logFields.body).toBe(RAW_BODY);
  });
});
