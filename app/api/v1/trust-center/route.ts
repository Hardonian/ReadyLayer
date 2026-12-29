/**
 * GET /api/v1/trust-center (#98: Public Trust Center Self-Governance Telemetry)
 */

import { NextResponse } from 'next/server';
import { buildTrustCenterTelemetry } from '@/lib/fleet/enterprise-ops';
import { computeWeakEtag } from '@/lib/perf/engine';

export const runtime = 'nodejs';

export async function GET(): Promise<NextResponse> {
  const telemetry = buildTrustCenterTelemetry();
  const body = JSON.stringify({ data: telemetry });
  return new NextResponse(body, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=120, stale-while-revalidate=300',
      ETag: computeWeakEtag(body),
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
