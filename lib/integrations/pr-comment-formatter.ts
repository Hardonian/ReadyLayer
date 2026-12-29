/**
 * Anti-Spam Sticky PR Comment Executive Summary Formatter (#28)
 *
 * Formats a single, continuously updated PR comment identified by an HTML marker
 * (`<!-- readylayer:sticky-summary -->`) containing:
 * - Verdict & Merge Confidence Certificate badge URL
 * - Blast-Radius tier & Slopsquatting summary
 * - Collapsible findings grouped by severity with copyable autofix hints
 * - Deterministic `policy_version_hash`, `decision_hash`, and `readylayer replay` command
 */

import type { CanonicalFinding } from '../provenance/evidence-formats';
import type { AutofixPatch } from '../autofix';
import type { BlastRadiusTier } from '../agent-guard/blast-radius';

export const STICKY_PR_COMMENT_MARKER = '<!-- readylayer:sticky-summary -->';

export interface PrSummaryCommentInput {
  repository: string;
  prNumber: number;
  commitSha: string;
  verdict: 'PASSED' | 'BLOCKED' | 'NEEDS_DUAL_CUSTODY';
  score: number;
  blastRadiusTier: BlastRadiusTier;
  policyVersionHash: string;
  decisionHash: string;
  findings: readonly CanonicalFinding[];
  autofixes?: readonly AutofixPatch[];
  suppressedLegacyCount?: number;
  appBaseUrl?: string;
}

function escapeMdCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

export function formatStickyPrSummaryComment(input: PrSummaryCommentInput): string {
  const baseUrl = (input.appBaseUrl || 'https://readylayer.io').replace(/\/$/, '');
  const badgeQuery = new URLSearchParams({
    repo: input.repository,
    pr: String(input.prNumber),
    sha: input.commitSha.slice(0, 12),
    score: String(Math.round(input.score)),
    verdict: input.verdict,
    tier: input.blastRadiusTier,
    decision: input.decisionHash.slice(0, 16),
    policy: input.policyVersionHash.slice(0, 16),
    issues: String(input.findings.length),
  });
  const badgeUrl = `${baseUrl}/api/v1/certificates/badge?${badgeQuery.toString()}`;

  const verdictHeader =
    input.verdict === 'PASSED'
      ? '✅ **ReadyLayer Governance Gate: PASSED**'
      : input.verdict === 'NEEDS_DUAL_CUSTODY'
        ? '🛡️ **ReadyLayer Governance Gate: DUAL-CUSTODY REQUIRED**'
        : '❌ **ReadyLayer Governance Gate: BLOCKED**';

  const critical = input.findings.filter((f) => f.severity === 'critical').length;
  const high = input.findings.filter((f) => f.severity === 'high').length;
  const medium = input.findings.filter((f) => f.severity === 'medium').length;
  const low = input.findings.filter((f) => f.severity === 'low').length;

  const lines: string[] = [
    STICKY_PR_COMMENT_MARKER,
    `### ${verdictHeader}`,
    '',
    `![ReadyLayer Merge Confidence Certificate](${badgeUrl})`,
    '',
    '| Readiness Score | Blast Radius | Findings (C / H / M / L) | Decision Hash |',
    '|---|---|---|---|',
    `| **${Math.round(input.score)}/100** | \`${input.blastRadiusTier}\` | \`${critical} / ${high} / ${medium} / ${low}\` | \`${input.decisionHash.slice(0, 16)}\` |`,
  ];

  if (input.suppressedLegacyCount && input.suppressedLegacyCount > 0) {
    lines.push(
      '',
      `_Ratchet mode suppressed **${input.suppressedLegacyCount}** pre-existing baseline finding(s); only new findings in this PR are evaluated._`
    );
  }

  if (input.findings.length > 0) {
    lines.push(
      '',
      `<details${input.verdict !== 'PASSED' ? ' open' : ''}>`,
      `<summary><strong>Findings (${input.findings.length})</strong></summary>`,
      '',
      '| Severity | Rule | Location | Message |',
      '|---|---|---|---|'
    );
    for (const f of input.findings.slice(0, 25)) {
      lines.push(
        `| \`${f.severity.toUpperCase()}\` | \`${escapeMdCell(f.ruleId)}\` | \`${escapeMdCell(f.file)}:${f.line}\` | ${escapeMdCell(f.message)} |`
      );
    }
    if (input.findings.length > 25) {
      lines.push('', `_...and ${input.findings.length - 25} more findings in SARIF artifact._`);
    }
    lines.push('</details>');
  }

  if (input.autofixes && input.autofixes.length > 0) {
    lines.push(
      '',
      '<details>',
      `<summary><strong>Suggested One-Click Autofixes (${input.autofixes.length})</strong></summary>`,
      ''
    );
    for (const patch of input.autofixes.slice(0, 10)) {
      lines.push(
        `#### \`${patch.file}:${patch.line}\` (\`${patch.ruleId}\`)`,
        patch.githubSuggestion,
        ''
      );
    }
    lines.push('</details>');
  }

  lines.push(
    '',
    '---',
    `<sub>Policy Hash: <code>${input.policyVersionHash.slice(0, 16)}</code> · Verify offline: <code>readylayer replay ${input.decisionHash.slice(0, 16)}</code></sub>`
  );

  return lines.join('\n');
}
