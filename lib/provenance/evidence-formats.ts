/**
 * Deterministic Evidence Export Formats (SARIF 2.1.0, JUnit XML, in-toto / SLSA)
 *
 * Guarantees canonically sorted, schema-validated audit artifacts with
 * reproducible `policy_version_hash` and `decision_hash` bindings.
 */

import { z } from 'zod';
import { sha256OfJson, stableStringify } from '../provenance';

export interface CanonicalFinding {
  ruleId: string;
  severity: 'critical' | 'high' | 'medium' | 'low';
  file: string;
  line: number;
  column?: number;
  message: string;
  fix?: string;
}

export const SarifLocationSchema = z.object({
  physicalLocation: z.object({
    artifactLocation: z.object({
      uri: z.string().min(1),
    }),
    region: z.object({
      startLine: z.number().int().min(1),
      startColumn: z.number().int().min(1),
    }),
  }),
});

export const SarifResultSchema = z.object({
  ruleId: z.string().min(1),
  level: z.enum(['error', 'warning', 'note']),
  message: z.object({
    text: z.string(),
  }),
  locations: z.array(SarifLocationSchema).min(1),
  partialFingerprints: z.record(z.string(), z.string()).optional(),
});

export const SarifRuleSchema = z.object({
  id: z.string().min(1),
  shortDescription: z.object({
    text: z.string(),
  }),
  defaultConfiguration: z.object({
    level: z.enum(['error', 'warning', 'note']),
  }),
});

export const SarifReportSchema = z.object({
  $schema: z.literal(
    'https://raw.githubusercontent.com/oasis-tcs/sarif-spec/master/Schemata/sarif-schema-2.1.0.json'
  ),
  version: z.literal('2.1.0'),
  runs: z
    .array(
      z.object({
        tool: z.object({
          driver: z.object({
            name: z.string().min(1),
            version: z.string().min(1),
            informationUri: z.string().url(),
            rules: z.array(SarifRuleSchema),
          }),
        }),
        results: z.array(SarifResultSchema),
        properties: z.object({
          policy_version_hash: z.string().min(1),
          decision_hash: z.string().min(1),
          blocked: z.boolean(),
        }),
      })
    )
    .min(1),
});

export type SarifReport = z.infer<typeof SarifReportSchema>;

export const InTotoStatementSchema = z.object({
  _type: z.literal('https://in-toto.io/Statement/v1'),
  subject: z
    .array(
      z.object({
        name: z.string().min(1),
        digest: z.object({
          sha256: z.string().regex(/^[a-f0-9]{64}$/i),
        }).catchall(z.string()),
      })
    )
    .min(1),
  predicateType: z.enum([
    'https://readylayer.dev/attestation/agent-governance/v1',
    'https://slsa.dev/provenance/v1',
  ]),
  predicate: z.object({
    builder: z.object({
      id: z.string().min(1),
      version: z.string().min(1),
    }),
    buildType: z.literal('https://readylayer.dev/agentic-delivery/v1'),
    invocation: z.object({
      agent: z.object({
        id: z.string().min(1),
        model: z.string().optional(),
        provider: z.string().optional(),
        promptHashes: z.array(z.string()),
      }),
      parameters: z.record(z.string(), z.unknown()),
      environment: z.object({
        platform: z.string(),
        nodeVersion: z.string(),
      }),
    }),
    governanceVerdict: z.object({
      decision: z.enum(['PASSED', 'BLOCKED', 'NEEDS_DUAL_CUSTODY']),
      deterministicScore: z.number().min(0).max(100),
      blastRadiusTier: z.string().min(1),
      slopsquattingFindings: z.number().int().min(0),
      policyChecksum: z.string().nullable(),
      policy_version_hash: z.string().min(1).optional(),
      decision_hash: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
      evaluatedAt: z.string().min(1),
    }),
    materials: z.array(
      z.object({
        uri: z.string().min(1),
        digest: z.record(z.string(), z.string()),
      })
    ),
  }),
  signature: z.object({
    keyId: z.string().min(1),
    algorithm: z.enum(['ed25519', 'hmac-sha256']),
    sig: z.string().min(1),
  }),
});

/**
 * Deterministically sort findings so equivalent scans yield identical hashes.
 */
export function sortFindingsDeterministically<T extends CanonicalFinding>(findings: readonly T[]): T[] {
  return [...findings].sort((a, b) => {
    const fileCmp = a.file.localeCompare(b.file);
    if (fileCmp !== 0) return fileCmp;
    if (a.line !== b.line) return a.line - b.line;
    const colA = a.column ?? 1;
    const colB = b.column ?? 1;
    if (colA !== colB) return colA - colB;
    const ruleCmp = a.ruleId.localeCompare(b.ruleId);
    if (ruleCmp !== 0) return ruleCmp;
    const sevCmp = a.severity.localeCompare(b.severity);
    if (sevCmp !== 0) return sevCmp;
    return a.message.localeCompare(b.message);
  });
}

/**
 * Compute reproducible SHA-256 decision hash over canonicalized governance inputs.
 */
export function computeDecisionHash(input: {
  policyVersionHash: string;
  blocked: boolean;
  score: number;
  rulesFired: readonly string[];
  findings: readonly CanonicalFinding[];
  waivedFindingIds?: readonly string[];
  diffHash?: string;
}): string {
  const sortedFindings = sortFindingsDeterministically(input.findings).map((f) => ({
    ruleId: f.ruleId,
    severity: f.severity,
    file: f.file.replace(/\\/g, '/'),
    line: f.line,
    column: f.column ?? 1,
    message: f.message,
  }));

  return sha256OfJson({
    policy_version_hash: input.policyVersionHash,
    diff_hash: input.diffHash ?? null,
    blocked: input.blocked,
    score: input.score,
    rules_fired: [...new Set(input.rulesFired)].sort(),
    waived_findings: [...(input.waivedFindingIds ?? [])].sort(),
    findings: sortedFindings,
  });
}

function severityToSarifLevel(severity: CanonicalFinding['severity']): 'error' | 'warning' | 'note' {
  if (severity === 'critical' || severity === 'high') return 'error';
  if (severity === 'medium') return 'warning';
  return 'note';
}

/**
 * Build a schema-validated, deterministically sorted SARIF 2.1.0 report.
 */
export function buildSarifReport(options: {
  findings: readonly CanonicalFinding[];
  policyVersionHash: string;
  decisionHash: string;
  blocked: boolean;
  toolVersion?: string;
}): SarifReport {
  const sorted = sortFindingsDeterministically(options.findings);

  const ruleMap = new Map<string, z.infer<typeof SarifRuleSchema>>();
  for (const finding of sorted) {
    if (!ruleMap.has(finding.ruleId)) {
      ruleMap.set(finding.ruleId, {
        id: finding.ruleId,
        shortDescription: { text: finding.ruleId },
        defaultConfiguration: { level: severityToSarifLevel(finding.severity) },
      });
    }
  }

  const rules = Array.from(ruleMap.values()).sort((a, b) => a.id.localeCompare(b.id));

  const results: Array<z.infer<typeof SarifResultSchema>> = sorted.map((finding) => {
    const normalizedFile = finding.file.replace(/\\/g, '/');
    const fingerprint = sha256OfJson({
      ruleId: finding.ruleId,
      file: normalizedFile,
      line: finding.line,
      message: finding.message,
    });
    return {
      ruleId: finding.ruleId,
      level: severityToSarifLevel(finding.severity),
      message: { text: finding.message },
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: normalizedFile },
            region: {
              startLine: Math.max(1, finding.line),
              startColumn: Math.max(1, finding.column ?? 1),
            },
          },
        },
      ],
      partialFingerprints: {
        primaryLocationLineHash: fingerprint.slice(0, 32),
      },
    };
  });

  const report: SarifReport = {
    $schema:
      'https://raw.githubusercontent.com/oasis-tcs/sarif-spec/master/Schemata/sarif-schema-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'ReadyLayer',
            version: options.toolVersion ?? '1.0.0',
            informationUri: 'https://readylayer.com',
            rules,
          },
        },
        results,
        properties: {
          policy_version_hash: options.policyVersionHash,
          decision_hash: options.decisionHash,
          blocked: options.blocked,
        },
      },
    ],
  };

  return SarifReportSchema.parse(report);
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Build a deterministic, properly escaped JUnit XML report for CI systems.
 */
export function buildJUnitXml(options: {
  suiteName?: string;
  findings: readonly CanonicalFinding[];
  policyVersionHash: string;
  decisionHash: string;
  blocked: boolean;
}): string {
  const suiteName = options.suiteName ?? 'ReadyLayer Governance Gate';
  const sorted = sortFindingsDeterministically(options.findings);
  const failures = sorted.filter((f) => f.severity === 'critical' || f.severity === 'high').length;
  const testsCount = Math.max(1, sorted.length);

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="${escapeXml(suiteName)}" tests="${testsCount}" failures="${failures}" errors="0">`,
    `  <testsuite name="${escapeXml(suiteName)}" tests="${testsCount}" failures="${failures}" errors="0">`,
    '    <properties>',
    `      <property name="policy_version_hash" value="${escapeXml(options.policyVersionHash)}" />`,
    `      <property name="decision_hash" value="${escapeXml(options.decisionHash)}" />`,
    `      <property name="blocked" value="${options.blocked ? 'true' : 'false'}" />`,
    '    </properties>',
  ];

  if (sorted.length === 0) {
    lines.push('    <testcase classname="readylayer.policy" name="governance.clean" />');
  } else {
    for (const finding of sorted) {
      const normalizedFile = finding.file.replace(/\\/g, '/');
      const caseName = `${finding.ruleId} (${normalizedFile}:${finding.line})`;
      if (finding.severity === 'critical' || finding.severity === 'high') {
        lines.push(`    <testcase classname="${escapeXml(normalizedFile)}" name="${escapeXml(caseName)}">`);
        lines.push(
          `      <failure type="${escapeXml(finding.severity.toUpperCase())}" message="${escapeXml(finding.message)}">${escapeXml(
            finding.fix ? `${finding.message}\nFix: ${finding.fix}` : finding.message
          )}</failure>`
        );
        lines.push('    </testcase>');
      } else {
        lines.push(`    <testcase classname="${escapeXml(normalizedFile)}" name="${escapeXml(caseName)}">`);
        lines.push(`      <system-out>${escapeXml(`[${finding.severity.toUpperCase()}] ${finding.message}`)}</system-out>`);
        lines.push('    </testcase>');
      }
    }
  }

  lines.push('  </testsuite>');
  lines.push('</testsuites>');
  return lines.join('\n');
}

/**
 * Validate an in-toto v1.0 / SLSA governance statement against strict schema.
 */
export function validateInTotoStatement(statement: unknown): z.infer<typeof InTotoStatementSchema> {
  return InTotoStatementSchema.parse(statement);
}

/**
 * Serialize any evidence object into canonical sorted JSON.
 */
export function toCanonicalEvidenceJson(value: unknown): string {
  return stableStringify(value);
}
