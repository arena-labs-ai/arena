import type { FastifyInstance } from 'fastify';
import type { AuthContext } from '../auth.js';
import type { Config } from '../config.js';
import { ApiPrefix, type PremiumRequestInput, PremiumRequestInputSchema } from '../contract.js';
import { requireAuth } from './helpers.js';

export const buildPremiumRequestSlackText = (
  input: PremiumRequestInput,
  auth: Pick<AuthContext, 'sub' | 'email' | 'name'>,
): string =>
  [
    `*New premium request* from ${input.fullName} (${input.companyName})`,
    `• Work email: ${input.workEmail}`,
    `• Company size: ${input.companySize}`,
    `• Role: ${input.role}`,
    `• Primary use case: ${input.primaryUseCase}`,
    `• Requested by: ${auth.name} <${auth.email}> (${auth.sub})`,
  ].join('\n');

const postToSlack = async (webhookUrl: string, text: string): Promise<void> => {
  const response = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  if (!response.ok) {
    throw new Error(`Slack webhook returned ${response.status}`);
  }
};

export const PREMIUM_REQUEST_WINDOW_MS = 60_000;
export const isWithinRateWindow = (lastSentMs: number | undefined, nowMs: number, windowMs: number): boolean =>
  lastSentMs !== undefined && nowMs - lastSentMs < windowMs;

const MAX_TRACKED_SENDERS = 10_000;

export const registerPremiumRequestRoute = (instance: FastifyInstance, config: Config): void => {
  // Per-instance rate-limit state; needs a shared store if the API scales past one task.
  const lastSentBySub = new Map<string, number>();

  instance.post(`${ApiPrefix}/premium-request`, async (request, reply) => {
    const auth = requireAuth(request);
    const input = PremiumRequestInputSchema.parse(request.body);

    if (!config.premiumLeadSlackWebhook) {
      request.log.warn('premium request received but PREMIUM_LEAD_SLACK_WEBHOOK is unset; dropping');
      return { status: 'ok' as const };
    }

    const now = Date.now();
    if (isWithinRateWindow(lastSentBySub.get(auth.sub), now, PREMIUM_REQUEST_WINDOW_MS)) {
      return reply.code(429).send({ error: 'rate_limited', message: 'Please wait before submitting another request.' });
    }
    // Claim the slot before the await, else two concurrent submits both pass; released on failure.
    if (lastSentBySub.size >= MAX_TRACKED_SENDERS) {
      const cutoff = now - PREMIUM_REQUEST_WINDOW_MS;
      for (const [sub, sentAt] of lastSentBySub) {
        if (sentAt < cutoff) lastSentBySub.delete(sub);
      }
      // All entries still fresh: evict the oldest so the map stays bounded.
      if (lastSentBySub.size >= MAX_TRACKED_SENDERS) {
        const oldest = lastSentBySub.keys().next().value;
        if (oldest !== undefined) lastSentBySub.delete(oldest);
      }
    }
    lastSentBySub.set(auth.sub, now);

    try {
      await postToSlack(config.premiumLeadSlackWebhook, buildPremiumRequestSlackText(input, auth));
    } catch (err) {
      lastSentBySub.delete(auth.sub);
      request.log.error({ err: err instanceof Error ? err.message : String(err) }, 'premium request Slack post failed');
      return reply.code(502).send({ error: 'slack_post_failed', message: 'Could not send the request. Please retry.' });
    }
    return { status: 'ok' as const };
  });
};
