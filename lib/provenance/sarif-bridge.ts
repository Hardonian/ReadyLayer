/**
 * External SARIF 2.1.0 Ingestion Bridge (#72)
 *
 * Normalizes SARIF reports emitted by Semgrep, ESLint, Ruff, Trivy, CodeQL,
 * or any SARIF 2.1.0 scanner into ReadyLayer canonical findings, deterministic
 * `decision_hash`, merged SARIF 2.1.0, and JUnit XML evidence.
 */

import { z } from 'zod';
import { sha256OfText } from '../provenance';
import {
  buildJUnitXml,
  buildSarifReport,
  computeDecisionHash,
  sortFindingsDeterministically,
  type CanonicalFinding,
  type SarifReport,
} from './evidence-formats';

const ExternalSarifInputSchema = z.object({
  version: z.string().optional(),
  runs: z.array(
    z.object({
      tool: z
        .object({
          driver: z
            .object({
              name: z.string().optional(),
              version: z.string().optional(),
            })
            .optional(),
        })
        .optional(),
      results: z
        .array(
          z.object({
            ruleId: z.string().optional(),
            level: z.enum(['error', 'warning', 'note', 'none']).optional(),
            message: z.object({ text: z.string().optional(), markdown: z.string().optional() }).optional(),
            locations: z
              .array(
                z.object({
                  physicalLocation: z
                    .object({
                      artifactLocation: z.object({ uri: z.string().optional() }).optional(),
                      region: z
                        .object({
                          startLine: z.number().int().optional(),
                          startColumn: z.number().int().optional(),
                        })
                        .optional(),
                    })
                    .optional(),
                })
              )
              .optional(),
          })
        )
        .optional(),
    })
  ),
});

export interface IngestedSarifBundle {
  sources: string[];
  findings: CanonicalFinding[];
  severityCounts: { critical: number; high: number; medium: number; low: number };
  blocked: boolean;
  score: number;
  policy_version_hash: string;
  decision_hash: string;
  mergedSarif: SarifReport;
  junitXml: string;
}

function mapSarifLevelToSeverity(
  level: string | undefined,
  ruleId: string
): CanonicalFinding['severity'] {
  if (level === 'error') {
    return /critical|secret|rce|sqli|injection|cve/i.test(ruleId) ? 'critical' : 'high';
  }
  if (level === 'warning') return 'medium';
  return 'low';
}

/**
 * Ingest one or more external SARIF 2.1.0 documents (Semgrep, ESLint, Ruff, Trivy, etc.)
 * and unify them into a single deterministic ReadyLayer governance verdict.
 */
export function ingestExternalSarifReports(
  reports: ReadonlyArray<unknown>,
  policySource: string = 'readylayer-sarif-bridge-v1'
): IngestedSarifBundle {
  const sources = new Set<string>();
  const deduped = new Map<string, CanonicalFinding>();

  for (const rawReport of reports) {
    const parsed = ExternalSarifInputSchema.parse(rawReport);
    for (const run of parsed.runs) {
      const toolName = (run.tool?.driver?.name || 'external-scanner').trim();
      sources.add(toolName);

      for (const res of run.results ?? []) {
        const rawRule = res.ruleId || 'unspecified-rule';
        const namespacedRule = rawRule.includes('.')
          ? rawRule
          : `${toolName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.${rawRule}`;
        const location = res.locations?.[0]?.physicalLocation;
        const file = (location?.artifactLocation?.uri || 'unknown').replace(/^file:\/\//, '').replace(/\\/g, '/');
        const line = Math.max(1, location?.region?.startLine ?? 1);
        const column = Math.max(1, location?.region?.startColumn ?? 1);
        const message = (res.message?.text || res.message?.markdown || `Finding from ${toolName}`).trim();
        const severity = mapSarifLevelToSeverity(res.level, namespacedRule);

        const finding: CanonicalFinding = {
          ruleId: namespacedRule,
          severity,
          file,
          line,
          column,
          message,
        };

        const dedupeKey = `${finding.file}:${finding.line}:${finding.ruleId}:${finding.message}`;
        if (!deduped.has(dedupeKey)) {
          deduped.set(dedupeKey, finding);
        }
      }
    }
  }

  const findings = sortFindingsDeterministically(Array.from(deduped.values()));
  const severityCounts = {
    critical: findings.filter((f) => f.severity === 'critical').length,
    high: findings.filter((f) => f.severity === 'high').length,
    medium: findings.filter((f) => f.severity === 'medium').length,
    low: findings.filter((f) => f.severity === 'low').length,
  };
  const blocked = severityCounts.critical > 0 || severityCounts.high > 0;
  const score = Math.max(
    0,
    100 -
      severityCounts.critical * 20 -
      severityCounts.high * 10 -
      severityCounts.medium * 5 -
      severityCounts.low * 2
  );
  const policyVersionHash = sha256OfText(policySource);
  const decisionHash = computeDecisionHash({
    policyVersionHash,
    blocked,
    score,
    rulesFired: findings.map((f) => f.ruleId),
    findings,
  });

  const mergedSarif = buildSarifReport({
    findings,
    policyVersionHash,
    decisionHash,
    blocked,
  });
  const junitXml = buildJUnitXml({
    suiteName: `ReadyLayer Unified SARIF Gate (${Array.from(sources).sort().join(', ')})`,
    findings,
    policyVersionHash,
    decisionHash,
    blocked,
  });

  return {
    sources: Array.from(sources).sort(),
    findings,
    severityCounts,
    blocked,
    score,
    policy_version_hash: policyVersionHash,
    decision_hash: decisionHash,
    mergedSarif,
    junitXml,
  };
}
