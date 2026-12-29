import { NextRequest, NextResponse } from 'next/server';
import { bitbucketWebhookHandler, BitbucketWebhookEvent } from '../../../../integrations/bitbucket/webhook';
import {
  webhookReplayProtection,
  validateWebhookTimestamp,
  validateWebhookNonce,
} from '../../../../lib/security/webhook-replay';
import { checkRateLimit, RateLimitConfig } from '../../../../lib/rate-limiting/redis-rate-limiter';
import { logger } from '../../../../observability/logging';
import { metrics } from '../../../../observability/metrics';
import { z } from 'zod';

// Webhook routes must use Node runtime for signature verification and raw body access
export const runtime = 'nodejs';

const WEBHOOK_RATE_LIMIT: RateLimitConfig = {
  windowMs: 60000,
  maxRequests: 100,
};

const BitbucketWebhookEventSchema = z.object({
  eventKey: z.string().optional(),
  pullRequest: z.record(z.string(), z.unknown()).optional(),
  repository: z.record(z.string(), z.unknown()).optional(),
}).passthrough();

/**
 * POST /api/webhooks/bitbucket
 * Handle Bitbucket webhooks with rate limiting, raw-body HMAC verification, and replay defense.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  const requestId = request.headers.get('x-request-id') || `req_${Date.now()}`;
  const log = logger.child({ requestId, handler: 'webhook-bitbucket' });

  try {
    const signature = request.headers.get('x-hub-signature') || '';
    const eventType = request.headers.get('x-event-key') || '';
    const installationId = request.headers.get('x-bitbucket-installation-id') || '';
    const timestamp = request.headers.get('x-hub-signature-timestamp') || '';
    const requestUuid = request.headers.get('x-request-uuid') || '';

    if (!signature || !eventType || !installationId) {
      return NextResponse.json(
        {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Missing required headers: x-hub-signature, x-event-key, x-bitbucket-installation-id',
          },
        },
        { status: 400 }
      );
    }

    const rateLimitResult = await checkRateLimit(`webhook:bitbucket:${installationId}`, WEBHOOK_RATE_LIMIT);
    if (!rateLimitResult.allowed) {
      metrics.increment('webhooks.rate_limited', { provider: 'bitbucket' });
      return NextResponse.json(
        {
          error: {
            code: 'RATE_LIMIT_EXCEEDED',
            message: 'Too many webhook requests. Please try again later.',
            resetAt: new Date(rateLimitResult.resetAt).toISOString(),
          },
        },
        { status: 429 }
      );
    }

    if (timestamp) {
      let ts: number;
      let validatedNonce: string;
      try {
        ts = validateWebhookTimestamp(timestamp);
        const rawNonce = requestUuid ? (requestUuid.includes(':') ? requestUuid : `${ts}:${requestUuid}`) : `${ts}:${requestId}`;
        validatedNonce = validateWebhookNonce(rawNonce);
      } catch {
        return NextResponse.json(
          {
            error: {
              code: 'INVALID_REPLAY_HEADERS',
              message: 'Invalid webhook timestamp or nonce format',
            },
          },
          { status: 400 }
        );
      }

      const isReplay = await webhookReplayProtection.isReplay('bitbucket', signature, ts, validatedNonce);
      if (isReplay) {
        metrics.increment('webhooks.replay_detected', { provider: 'bitbucket' });
        return NextResponse.json(
          {
            error: {
              code: 'REPLAY_DETECTED',
              message: 'Webhook request is a replay of a previously seen request',
            },
          },
          { status: 400 }
        );
      }
    }

    let payload: string;
    let event: unknown;

    try {
      payload = await request.text();
    } catch (error) {
      log.error(error, 'Failed to read webhook payload');
      return NextResponse.json(
        {
          error: {
            code: 'INVALID_PAYLOAD',
            message: 'Failed to read webhook payload',
          },
        },
        { status: 400 }
      );
    }

    try {
      event = JSON.parse(payload);
    } catch (error) {
      log.error(error, 'Failed to parse webhook payload as JSON');
      return NextResponse.json(
        {
          error: {
            code: 'INVALID_JSON',
            message: 'Webhook payload is not valid JSON',
          },
        },
        { status: 400 }
      );
    }

    const parsed = BitbucketWebhookEventSchema.safeParse(event);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: {
            code: 'INVALID_EVENT',
            message: 'Webhook event payload validation failed',
            details: parsed.error.issues,
          },
        },
        { status: 400 }
      );
    }

    const normalizedEvent: BitbucketWebhookEvent = {
      ...(parsed.data as BitbucketWebhookEvent),
      eventKey: parsed.data.eventKey || eventType,
    };

    log.info({
      eventType,
      installationId,
      eventKey: normalizedEvent.eventKey,
    }, 'Received Bitbucket webhook');

    await bitbucketWebhookHandler.handleEvent(normalizedEvent, installationId, signature, payload);

    metrics.increment('webhooks.received', { provider: 'bitbucket', event: eventType });

    return NextResponse.json({ received: true }, { status: 200 });
  } catch (error) {
    log.error(error, 'Webhook handling failed');
    metrics.increment('webhooks.failed', { provider: 'bitbucket' });

    if (error instanceof Error && error.message.includes('Invalid webhook signature')) {
      return NextResponse.json(
        {
          error: {
            code: 'INVALID_SIGNATURE',
            message: 'Webhook signature validation failed',
          },
        },
        { status: 401 }
      );
    }

    return NextResponse.json(
      {
        error: {
          code: 'WEBHOOK_FAILED',
          message: 'Webhook processing failed. Please check webhook configuration and try again.',
        },
      },
      { status: 500 }
    );
  }
}
