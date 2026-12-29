/**
 * POST /api/v1/evaluate/chaos
 *
 * Executes ReadyLayer's deterministic Chaos Guard red-team simulation
 * (rate-limited, zero external network calls, zero secrets required).
 */

import { NextRequest, NextResponse } from 'next/server';
import { runChaosGuardSimulation } from '@/lib/agent-guard/chaos-guard';
import { checkRateLimit } from '@/lib/rate-limiting/redis-rate-limiter';

export const runtime = 'nodejs';

export async function POST(request: NextRequest): Promise<NextResponse> {
  const clientIp =
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    request.headers.get('x-real-ip') ||
    'anonymous';

  const limit = await checkRateLimit(`evaluate:chaos:${clientIp}`, {
    windowMs: 60_000,
    maxRequests: 20,
  });
  if (!limit.allowed) {
    return NextResponse.json(
      {
        error: {
          code: 'RATE_LIMIT_EXCEEDED',
          message: 'Too many simulation requests. Please retry shortly.',
        },
      },
      { status: 429 }
    );
  }

  const report = await runChaosGuardSimulation();
  return NextResponse.json({ data: report }, { status: 200 });
}
