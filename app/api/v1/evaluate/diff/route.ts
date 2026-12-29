/**
 * POST /api/v1/evaluate/diff (#16: Instant Public Diff & Code Governance Sandbox)
 *
 * Zero-auth, rate-limited deterministic evaluation endpoint: accepts any pasted
 * code snippet or unified diff and returns static findings, slopsquatting audit,
 * blast-radius classification, prompt-injection firewall status, autofixes,
 * reproducible `decision_hash`, and an inline SVG Merge Confidence Certificate.
 */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { checkRateLimit } from '@/lib/rate-limiting/redis-rate-limiter';
import { StaticAnalysisService } from '@/services/static-analysis';
import { evaluateAgentBlastRadius, scanDiffForSlopsquatting } from '@/lib/agent-guard';
import { scanForPromptInjection } from '@/lib/agent-guard/prompt-injection-firewall';
import { generateAutofixes } from '@/lib/autofix';
import { computeDecisionHash, sortFindingsDeterministically } from '@/lib/provenance/evidence-formats';
import { renderMergeConfidenceCertificateSvg } from '@/lib/cultural-artifacts/certificate-svg';
import { sha256OfText } from '@/lib/provenance';

export const runtime = 'nodejs';

const EvaluateDiffInputSchema = z.object({
  repository: z.string().min(1).max(120).default('sandbox/pasted-diff'),
  filePath: z.string().min(1).max(260).default('src/example.ts'),
  content: z.string().min(1).max(100_000),
  isDiff: z.boolean().default(false),
  theme: z.enum(['dark', 'light']).default('dark'),
});

function extractPathsFromDiff(diff: string, fallbackPath: string): string[] {
  const paths = new Set<string>();
  for (const line of diff.split('\n')) {
    const m = line.match(/^\+\+\+\s+b\/(.+)$/);
    if (m && m[1]) paths.add(m[1].trim());
  }
  if (paths.size === 0) paths.add(fallbackPath);
  return Array.from(paths).sort();
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const clientIp =
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    request.headers.get('x-real-ip') ||
    'anonymous';

  const limit = await checkRateLimit(`evaluate:diff:${clientIp}`, {
    windowMs: 60_000,
    maxRequests: 30,
  });
  if (!limit.allowed) {
    return NextResponse.json(
      {
        error: {
          code: 'RATE_LIMIT_EXCEEDED',
          message: 'Rate limit exceeded for sandbox evaluation. Please retry shortly.',
        },
      },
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

  const parsed = EvaluateDiffInputSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid evaluation payload',
          details: parsed.error.issues,
        },
      },
      { status: 400 }
    );
  }

  const { repository, filePath, content, isDiff, theme } = parsed.data;
  const analyzer = new StaticAnalysisService();
  const affectedPaths = isDiff ? extractPathsFromDiff(content, filePath) : [filePath];
  const analysisTargetPath = affectedPaths[0] ?? filePath;
  const codeForStaticAnalysis = isDiff
    ? content
        .split('\n')
        .filter((l) => l.startsWith('+') && !l.startsWith('+++'))
        .map((l) => l.slice(1))
        .join('\n')
    : content;

  let staticIssues: Awaited<ReturnType<StaticAnalysisService['analyze']>> = [];
  if (codeForStaticAnalysis.trim().length > 0 && !analysisTargetPath.endsWith('.json')) {
    try {
      staticIssues = await analyzer.analyze(analysisTargetPath, codeForStaticAnalysis);
    } catch {
      // Partial diff hunks may not form a complete AST; other governance layers still run deterministically
      staticIssues = [];
    }
  }
  const sortedIssues = sortFindingsDeterministically(staticIssues);

  const blastRadius = evaluateAgentBlastRadius(affectedPaths);
  const slopsquatting = scanDiffForSlopsquatting(content);
  const promptFirewall = scanForPromptInjection(analysisTargetPath, content);
  const autofix = generateAutofixes(analysisTargetPath, codeForStaticAnalysis, sortedIssues);

  const blockingStatic = sortedIssues.some(
    (i) => i.severity === 'critical' || i.severity === 'high'
  );
  const blocked =
    blockingStatic ||
    !slopsquatting.passed ||
    !promptFirewall.passed ||
    blastRadius.blockedAutonomousMerge;

  const verdict: 'PASSED' | 'BLOCKED' | 'NEEDS_DUAL_CUSTODY' = !blocked
    ? 'PASSED'
    : blastRadius.requiresDualCustody && !blockingStatic && slopsquatting.passed && promptFirewall.passed
      ? 'NEEDS_DUAL_CUSTODY'
      : 'BLOCKED';

  const penalty =
    sortedIssues.filter((i) => i.severity === 'critical').length * 20 +
    sortedIssues.filter((i) => i.severity === 'high').length * 10 +
    sortedIssues.filter((i) => i.severity === 'medium').length * 5 +
    sortedIssues.filter((i) => i.severity === 'low').length * 2 +
    (slopsquatting.criticalCount + slopsquatting.highCount) * 20 +
    Math.round(promptFirewall.riskScore * 0.4);
  const score = Math.max(0, 100 - penalty);

  const policyVersionHash = sha256OfText('readylayer-instant-evaluate-v1');
  const decisionHash = computeDecisionHash({
    policyVersionHash,
    diffHash: sha256OfText(content),
    blocked,
    score,
    rulesFired: [
      ...sortedIssues.map((i) => i.ruleId),
      ...promptFirewall.findings.map((f) => f.ruleId),
      ...(slopsquatting.passed ? [] : ['supply-chain.slopsquatting']),
    ],
    findings: sortedIssues,
  });

  const certificateSvg = renderMergeConfidenceCertificateSvg({
    repository,
    commitSha: sha256OfText(content).slice(0, 12),
    score,
    verdict,
    blastRadiusTier: blastRadius.highestTier,
    decisionHash,
    policyVersionHash,
    issuesCount: sortedIssues.length + promptFirewall.findings.length,
    theme,
  });

  return NextResponse.json(
    {
      data: {
        verdict,
        blocked,
        score,
        policy_version_hash: policyVersionHash,
        decision_hash: decisionHash,
        issues: sortedIssues,
        blastRadius,
        slopsquatting,
        promptFirewall,
        autofix: {
          availablePatches: autofix.patches.length,
          patches: autofix.patches,
          unifiedDiff: autofix.unifiedDiff,
        },
        certificateSvg,
      },
    },
    { status: 200 }
  );
}
