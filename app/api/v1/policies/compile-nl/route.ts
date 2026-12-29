/**
 * POST /api/v1/policies/compile-nl (#18: Natural-Language Policy Compiler API)
 */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { compileNaturalLanguagePolicy } from '@/lib/onboarding/progressive-ramp';
import { checkRateLimit } from '@/lib/rate-limiting/redis-rate-limiter';

export const runtime = 'nodejs';

const CompileNlSchema = z.object({
  instruction: z.string().min(8).max(1000),
});

export async function POST(request: NextRequest): Promise<NextResponse> {
  const clientIp =
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    request.headers.get('x-real-ip') ||
    'anonymous';

  const limit = await checkRateLimit(`policy:compile-nl:${clientIp}`, {
    windowMs: 60_000,
    maxRequests: 30,
  });
  if (!limit.allowed) {
    return NextResponse.json(
      { error: { code: 'RATE_LIMIT_EXCEEDED', message: 'Rate limit exceeded' } },
      { status: 429 }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: { code: 'INVALID_JSON', message: 'Request body must be valid JSON' } },
      { status: 400 }
    );
  }

  const parsed = CompileNlSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Instruction must be 8–1000 characters',
          details: parsed.error.issues,
        },
      },
      { status: 400 }
    );
  }

  const compiled = compileNaturalLanguagePolicy(parsed.data.instruction);
  return NextResponse.json({ data: compiled }, { status: 200 });
}
