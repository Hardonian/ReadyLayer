/**
 * GET /api/v1/certificates/badge
 *
 * Returns a cacheable, XSS-safe SVG Merge Confidence Certificate badge
 * for embedding in PR comments, READMEs, and release notes.
 */

import { NextRequest, NextResponse } from 'next/server';
import {
  MergeCertificateBadgeInputSchema,
  renderMergeConfidenceCertificateSvg,
} from '@/lib/cultural-artifacts/certificate-svg';

export const runtime = 'nodejs';

export async function GET(request: NextRequest): Promise<NextResponse> {
  const { searchParams } = new URL(request.url);

  const rawScore = Number.parseFloat(searchParams.get('score') ?? '100');
  const rawIssues = Number.parseInt(searchParams.get('issues') ?? '0', 10);
  const rawPr = searchParams.get('pr');
  const prNumber = rawPr ? Number.parseInt(rawPr, 10) : undefined;

  const parsed = MergeCertificateBadgeInputSchema.safeParse({
    repository: searchParams.get('repo') ?? 'readylayer/repository',
    prNumber: Number.isFinite(prNumber) && (prNumber ?? 0) > 0 ? prNumber : undefined,
    commitSha: searchParams.get('sha') ?? 'HEAD',
    score: Number.isFinite(rawScore) ? rawScore : 100,
    verdict: searchParams.get('verdict') ?? 'PASSED',
    blastRadiusTier: searchParams.get('tier') ?? 'TIER_2_APPLICATION',
    decisionHash: searchParams.get('decision') ?? '0000000000000000',
    policyVersionHash: searchParams.get('policy') ?? '0000000000000000',
    issuesCount: Number.isFinite(rawIssues) ? Math.max(0, rawIssues) : 0,
    theme: searchParams.get('theme') === 'light' ? 'light' : 'dark',
  });

  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid certificate badge query parameters',
          details: parsed.error.issues,
        },
      },
      { status: 400 }
    );
  }

  const svg = renderMergeConfidenceCertificateSvg(parsed.data);

  return new NextResponse(svg, {
    status: 200,
    headers: {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=300, stale-while-revalidate=600',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
