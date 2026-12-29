/**
 * Post-Incident → Policy Rule Auto-Distiller (#31)
 *
 * Converts a production incident description, revert diff, or root-cause snippet
 * into a deterministic ReadyLayer YAML policy rule plus positive (regression) and
 * negative (clean) unit test fixtures — building an institutional immune system.
 */

import { createHash } from 'node:crypto';
import { z } from 'zod';

export const IncidentDistillInputSchema = z.object({
  incidentId: z.string().min(1).max(80),
  title: z.string().min(3).max(200),
  summary: z.string().min(5).max(2000).optional(),
  badDiff: z.string().min(1).max(50_000),
  severity: z.enum(['critical', 'high', 'medium', 'low']).default('high'),
  targetPaths: z.array(z.string()).optional(),
});

export type IncidentDistillInput = z.infer<typeof IncidentDistillInputSchema>;

export interface DistilledPolicyRule {
  ruleId: string;
  incidentId: string;
  name: string;
  severity: 'critical' | 'high' | 'medium' | 'low';
  action: 'block' | 'warn';
  pattern: string;
  pathGlobs: string[];
  remediation: string;
  ruleChecksum: string;
  yamlSnippet: string;
  testFixtures: {
    positiveRegressionSnippet: string;
    negativeCleanSnippet: string;
    vitestTemplate: string;
  };
}

interface HeuristicSignature {
  regex: RegExp;
  ruleSuffix: string;
  pattern: string;
  remediation: string;
  cleanExample: string;
}

const INCIDENT_SIGNATURES: HeuristicSignature[] = [
  {
    regex: /ALTER\s+TABLE\s+[^;]+ENABLE\s+ROW\s+LEVEL\s+SECURITY/i,
    ruleSuffix: 'rls-force-required',
    pattern: 'ALTER\\s+TABLE\\s+[^;]+ENABLE\\s+ROW\\s+LEVEL\\s+SECURITY(?![\\s\\S]*FORCE\\s+ROW\\s+LEVEL\\s+SECURITY)',
    remediation: 'Pair every `ENABLE ROW LEVEL SECURITY` statement with `FORCE ROW LEVEL SECURITY` and an explicit `WITH CHECK` clause.',
    cleanExample: 'ALTER TABLE "Repository" ENABLE ROW LEVEL SECURITY;\nALTER TABLE "Repository" FORCE ROW LEVEL SECURITY;',
  },
  {
    regex: /Buffer\.from\([^)]+\)\.equals\(/,
    ruleSuffix: 'timing-safe-compare-required',
    pattern: 'Buffer\\.from\\([^)]+\\)\\.equals\\(',
    remediation: 'Use `crypto.timingSafeEqual` (via `secureCompare`) instead of `Buffer.equals` for secrets and HMAC signatures.',
    cleanExample: 'const ok = secureCompare(providedSignature, expectedSignature);',
  },
  {
    regex: /\b(?:exec|execSync)\s*\(/,
    ruleSuffix: 'no-shell-exec-interpolation',
    pattern: '\\b(?:exec|execSync)\\s*\\(',
    remediation: 'Use argument-array process spawning (`execFile` / `spawn` with `shell: false`) instead of shell interpolation.',
    cleanExample: "spawn('git', ['status', '--short'], { shell: false });",
  },
  {
    regex: /\b(?:prisma\.\$queryRawUnsafe|\$executeRawUnsafe)\b/,
    ruleSuffix: 'no-raw-unsafe-sql',
    pattern: '\\$(?:query|execute)RawUnsafe\\s*\\(',
    remediation: 'Replace `$queryRawUnsafe` / `$executeRawUnsafe` with parameterized tagged template `$queryRaw` queries.',
    cleanExample: 'await prisma.$queryRaw`SELECT id FROM "Repository" WHERE id = ${repoId}`;',
  },
  {
    regex: /@ts-ignore|@ts-expect-error|\bas\s+any\b/,
    ruleSuffix: 'no-type-safety-bypass',
    pattern: '@ts-ignore|@ts-expect-error|\\bas\\s+any\\b',
    remediation: 'Narrow unknown inputs with Zod schemas or explicit type guards rather than bypassing TypeScript.',
    cleanExample: 'const parsed = schema.parse(unknownInput);',
  },
  {
    regex: /fetch\s*\(\s*(?:req|request|body|params|url|targetUrl)/i,
    ruleSuffix: 'ssrf-safe-fetch-required',
    pattern: 'fetch\\s*\\(\\s*(?:req|request|body|params|url|targetUrl)',
    remediation: 'Route outbound URL fetches through `safeFetch()` (`lib/security/ssrf.ts`) to block private IPs, metadata hosts, and unsafe redirects.',
    cleanExample: 'const response = await safeFetch(targetUrl, { method: "POST" });',
  },
];

function extractAddedLines(diff: string): string[] {
  const lines = diff
    .split('\n')
    .filter((line) => line.startsWith('+') && !line.startsWith('+++'))
    .map((line) => line.slice(1).trim())
    .filter((line) => line.length >= 6 && !line.startsWith('//') && !line.startsWith('#'));

  if (lines.length > 0) return lines;
  return diff
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length >= 6);
}

function escapeRegexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractTargetGlobs(diff: string, explicit?: string[]): string[] {
  if (explicit && explicit.length > 0) {
    return [...new Set(explicit)].sort();
  }

  const paths = new Set<string>();
  for (const line of diff.split('\n')) {
    const match = line.match(/^\+\+\+\s+b\/(.+)$/);
    if (match && match[1]) {
      const ext = match[1].split('.').pop();
      paths.add(ext ? `**/*.${ext}` : match[1]);
    }
  }

  return paths.size > 0 ? Array.from(paths).sort() : ['**/*.ts', '**/*.tsx'];
}

/**
 * Deterministically distill an incident diff/postmortem into a ReadyLayer policy rule + test suite.
 */
export function distillIncidentToPolicyRule(
  rawInput: IncidentDistillInput
): DistilledPolicyRule {
  const input = IncidentDistillInputSchema.parse(rawInput);
  const addedLines = extractAddedLines(input.badDiff);
  const combinedAdded = addedLines.join('\n');
  const slug = input.incidentId
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

  const matchedSig = INCIDENT_SIGNATURES.find((sig) => sig.regex.test(combinedAdded));
  const fallbackLine = addedLines[0] ?? input.badDiff.trim().slice(0, 80);

  const ruleId = matchedSig
    ? `incident.${slug}.${matchedSig.ruleSuffix}`
    : `incident.${slug}.regression-guard`;
  const pattern = matchedSig ? matchedSig.pattern : escapeRegexLiteral(fallbackLine);
  const remediation =
    matchedSig?.remediation ??
    `Prevent recurrence of incident ${input.incidentId} (${input.title}). Replace unsafe pattern and add a regression test.`;
  const positiveRegressionSnippet = matchedSig
    ? addedLines.find((l) => matchedSig.regex.test(l)) ?? combinedAdded
    : fallbackLine;
  const negativeCleanSnippet =
    matchedSig?.cleanExample ?? `// Safe refactored implementation verified for ${input.incidentId}`;
  const pathGlobs = extractTargetGlobs(input.badDiff, input.targetPaths);
  const action: 'block' | 'warn' =
    input.severity === 'critical' || input.severity === 'high' ? 'block' : 'warn';

  const ruleChecksum = createHash('sha256')
    .update(JSON.stringify({ ruleId, severity: input.severity, pattern, pathGlobs }))
    .digest('hex');

  const yamlSnippet = [
    `# Distilled from incident ${input.incidentId}: ${input.title}`,
    `# Checksum: ${ruleChecksum.slice(0, 16)}`,
    `- id: "${ruleId}"`,
    `  name: "${input.title.replace(/"/g, '\\"')}"`,
    `  severity: "${input.severity}"`,
    `  action: "${action}"`,
    `  paths:`,
    ...pathGlobs.map((g) => `    - "${g}"`),
    `  pattern: ${JSON.stringify(pattern)}`,
    `  remediation: ${JSON.stringify(remediation)}`,
  ].join('\n');

  const vitestTemplate = [
    `import { describe, it, expect } from 'vitest';`,
    ``,
    `describe('Policy regression: ${ruleId}', () => {`,
    `  const ruleRegex = new RegExp(${JSON.stringify(pattern)}, 'm');`,
    ``,
    `  it('blocks the incident regression pattern (${input.incidentId})', () => {`,
    `    expect(ruleRegex.test(${JSON.stringify(positiveRegressionSnippet)})).toBe(true);`,
    `  });`,
    ``,
    `  it('allows the safe remediated pattern', () => {`,
    `    expect(ruleRegex.test(${JSON.stringify(negativeCleanSnippet)})).toBe(false);`,
    `  });`,
    `});`,
  ].join('\n');

  return {
    ruleId,
    incidentId: input.incidentId,
    name: input.title,
    severity: input.severity,
    action,
    pattern,
    pathGlobs,
    remediation,
    ruleChecksum,
    yamlSnippet,
    testFixtures: {
      positiveRegressionSnippet,
      negativeCleanSnippet,
      vitestTemplate,
    },
  };
}
