/**
 * Shareable SVG Merge Confidence Certificate Generator (#81)
 *
 * Produces self-contained, zero-script, XSS-safe SVG governance receipts
 * embedding readiness score, blast-radius tier, decision_hash, policy_version_hash,
 * and verification link for PR comments, release notes, and READMEs.
 */

import { z } from 'zod';

export const MergeCertificateBadgeInputSchema = z.object({
  repository: z.string().min(1).max(120),
  prNumber: z.number().int().positive().optional(),
  commitSha: z.string().min(4).max(64).default('HEAD'),
  score: z.number().min(0).max(100),
  verdict: z.enum(['PASSED', 'BLOCKED', 'NEEDS_DUAL_CUSTODY']),
  blastRadiusTier: z
    .enum(['TIER_0_CRITICAL', 'TIER_1_PERSISTENCE', 'TIER_2_APPLICATION', 'TIER_3_SAFE'])
    .default('TIER_2_APPLICATION'),
  decisionHash: z.string().min(8).max(64),
  policyVersionHash: z.string().min(8).max(64),
  issuesCount: z.number().int().min(0).default(0),
  theme: z.enum(['dark', 'light']).default('dark'),
});

export type MergeCertificateBadgeInput = z.infer<typeof MergeCertificateBadgeInputSchema>;

function escapeSvgText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getVerdictPalette(verdict: MergeCertificateBadgeInput['verdict']): {
  accent: string;
  badgeBg: string;
  label: string;
} {
  if (verdict === 'PASSED') {
    return { accent: '#10b981', badgeBg: '#064e3b', label: 'VERIFIED PASS' };
  }
  if (verdict === 'NEEDS_DUAL_CUSTODY') {
    return { accent: '#f59e0b', badgeBg: '#78350f', label: 'DUAL CUSTODY' };
  }
  return { accent: '#ef4444', badgeBg: '#7f1d1d', label: 'BLOCKED' };
}

/**
 * Render a deterministic, embeddable SVG Merge Confidence Certificate card (640x196).
 */
export function renderMergeConfidenceCertificateSvg(
  rawInput: MergeCertificateBadgeInput
): string {
  const input = MergeCertificateBadgeInputSchema.parse(rawInput);
  const isDark = input.theme === 'dark';
  const palette = getVerdictPalette(input.verdict);

  const bg = isDark ? '#0b1020' : '#ffffff';
  const border = isDark ? '#1e293b' : '#cbd5e1';
  const primaryText = isDark ? '#f8fafc' : '#0f172a';
  const mutedText = isDark ? '#94a3b8' : '#475569';
  const chipBg = isDark ? '#131c31' : '#f1f5f9';

  const scoreRounded = Math.round(input.score);
  const ringCircumference = 2 * Math.PI * 34;
  const ringDashOffset = ringCircumference * (1 - scoreRounded / 100);

  const titleTarget = input.prNumber
    ? `${input.repository} #${input.prNumber}`
    : `${input.repository} @ ${input.commitSha.slice(0, 7)}`;

  const shortDecision = input.decisionHash.slice(0, 16);
  const shortPolicy = input.policyVersionHash.slice(0, 16);
  const tierLabel = input.blastRadiusTier.replace(/_/g, ' ');

  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="196" viewBox="0 0 640 196" role="img" aria-label="ReadyLayer Merge Confidence Certificate">',
    '  <title>ReadyLayer Merge Confidence Certificate</title>',
    '  <defs>',
    '    <linearGradient id="rl-accent" x1="0%" y1="0%" x2="100%" y2="0%">',
    `      <stop offset="0%" stop-color="${palette.accent}" />`,
    '      <stop offset="100%" stop-color="#3b82f6" />',
    '    </linearGradient>',
    '  </defs>',
    `  <rect x="1" y="1" width="638" height="194" rx="14" fill="${bg}" stroke="${border}" stroke-width="1.5" />`,
    '  <rect x="1" y="1" width="638" height="5" rx="3" fill="url(#rl-accent)" />',
    '',
    '  <!-- Score Ring -->',
    '  <g transform="translate(68, 102)">',
    `    <circle cx="0" cy="0" r="34" fill="none" stroke="${border}" stroke-width="7" />`,
    `    <circle cx="0" cy="0" r="34" fill="none" stroke="${palette.accent}" stroke-width="7" stroke-linecap="round" stroke-dasharray="${ringCircumference.toFixed(2)}" stroke-dashoffset="${ringDashOffset.toFixed(2)}" transform="rotate(-90)" />`,
    `    <text x="0" y="6" text-anchor="middle" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="22" font-weight="700" fill="${primaryText}">${scoreRounded}</text>`,
    `    <text x="0" y="21" text-anchor="middle" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="9" font-weight="600" fill="${mutedText}">CONFIDENCE</text>`,
    '  </g>',
    '',
    '  <!-- Header & Verdict -->',
    `  <text x="128" y="40" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="11" font-weight="700" letter-spacing="1.2" fill="${mutedText}">READYLAYER MERGE CONFIDENCE CERTIFICATE</text>`,
    `  <rect x="492" y="22" width="128" height="24" rx="12" fill="${palette.badgeBg}" stroke="${palette.accent}" stroke-width="1" />`,
    `  <text x="556" y="38" text-anchor="middle" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="10.5" font-weight="700" fill="#ffffff">${escapeSvgText(palette.label)}</text>`,
    `  <text x="128" y="68" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="18" font-weight="700" fill="${primaryText}">${escapeSvgText(titleTarget)}</text>`,
    `  <text x="128" y="90" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="12" fill="${mutedText}">Blast Radius: ${escapeSvgText(tierLabel)}  ·  Findings: ${input.issuesCount}</text>`,
    '',
    '  <!-- Cryptographic Proof Chips -->',
    `  <rect x="128" y="108" width="240" height="34" rx="8" fill="${chipBg}" stroke="${border}" stroke-width="1" />`,
    `  <text x="140" y="122" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="9.5" fill="${mutedText}">DECISION HASH (SHA-256)</text>`,
    `  <text x="140" y="136" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="11.5" font-weight="700" fill="${primaryText}">${escapeSvgText(shortDecision)}</text>`,
    '',
    `  <rect x="380" y="108" width="240" height="34" rx="8" fill="${chipBg}" stroke="${border}" stroke-width="1" />`,
    `  <text x="392" y="122" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="9.5" fill="${mutedText}">POLICY VERSION HASH</text>`,
    `  <text x="392" y="136" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="11.5" font-weight="700" fill="${primaryText}">${escapeSvgText(shortPolicy)}</text>`,
    '',
    `  <text x="128" y="172" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="10.5" fill="${mutedText}">Verify offline: readylayer replay ${escapeSvgText(shortDecision)}  ·  in-toto v1.0 / SARIF 2.1.0</text>`,
    '</svg>',
  ].join('\n');
}
