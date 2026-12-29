import { NextRequest, NextResponse } from 'next/server';
import { gitlabWebhookHandler, GitLabWebhookEvent } from '../../../../integrations/gitlab/webhook';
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

export const GitLabWebhookEventSchema = z.object({
  object_kind: z.string(),
  project: z
    .object({
      path_with_namespace: z.string().optional(),
    })
    .optional(),
  object_attributes: z.record(z.string(), z.unknown()).optional(),
  merge_request: z.record(z.string(), z.unknown()).optional(),
  pipeline: z.record(z.string(), z.unknown()).optional(),
}).passthrough();

/**
 * POST /api/webhooks/gitlab
 * Handle GitLab webhooks with rate limiting, timing-safe token validation, and replay protection.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  const requestId = request.headers.get('x-request-id') || `req_${Date.now()}`;
  const log = logger.child({ requestId, handler: 'webhook-gitlab' });

  try {
    const token = request.headers.get('x-gitlab-token') || '';
    const eventType = request.headers.get('x-gitlab-event') || '';
    const installationId = request.headers.get('x-gitlab-installation-id') || '';
    const timestamp = request.headers.get('x-gitlab-webhook-timestamp') || '';
    const nonce = request.headers.get('x-gitlab-event-uuid') || request.headers.get('x-gitlab-webhook-nonce') || '';

    if (!token || !eventType || !installationId) {
      return NextResponse.json(
        {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Missing required headers: x-gitlab-token, x-gitlab-event, x-gitlab-installation-id',
          },
        },
        { status: 400 }
      );
    }

    const rateLimitResult = await checkRateLimit(`webhook:gitlab:${installationId}`, WEBHOOK_RATE_LIMIT);
    if (!rateLimitResult.allowed) {
      metrics.increment('webhooks.rate_limited', { provider: 'gitlab' });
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
        validatedNonce = nonce ? validateWebhookNonce(nonce.includes(':') ? nonce : `${ts}:${nonce}`) : `${ts}:${requestId}`;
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

      const isReplay = await webhookReplayProtection.isReplay('gitlab', `${installationId}:${validatedNonce}`, ts, validatedNonce);
      if (isReplay) {
        metrics.increment('webhooks.replay_detected', { provider: 'gitlab' });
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

    const parsed = GitLabWebhookEventSchema.safeParse(event);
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
    const eventData = parsed.data as GitLabWebhookEvent;

    log.info({
      eventType,
      installationId,
      objectKind: eventData.object_kind,
    }, 'Received GitLab webhook');

    await gitlabWebhookHandler.handleEvent(eventData, installationId, token, payload);

    metrics.increment('webhooks.received', { provider: 'gitlab', event: eventType });

    return NextResponse.json({ received: true }, { status: 200 });
  } catch (error) {
    log.error(error, 'Webhook handling failed');
    metrics.increment('webhooks.failed', { provider: 'gitlab' });

    if (error instanceof Error && error.message.includes('Invalid webhook token')) {
      return NextResponse.json(
        {
          error: {
            code: 'INVALID_SIGNATURE',
            message: 'Webhook token validation failed',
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
