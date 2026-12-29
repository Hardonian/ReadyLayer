/**
 * Institutional Immune System & Compounding Moat Engine
 * Covers Roadmap Items: #32, #33, #34, #35, #36, #37, #38, #39, #40
 */

import { sha256OfJson } from '../provenance';
import type { StarterPolicyRuleSpec } from '../policy/starter-packs';

// ============================================================================
// #32: Org-Specific Failure Memory Graph
// ============================================================================

export interface FailureIncidentNode {
  incidentId: string;
  filePath: string;
  ruleId?: string;
  occurredAtIso: string;
  severity: 'critical' | 'high' | 'medium';
  summary: string;
}

export class FailureMemoryGraph {
  private readonly byFile = new Map<string, FailureIncidentNode[]>();

  recordIncident(node: FailureIncidentNode): void {
    const normalized = node.filePath.replace(/\\/g, '/');
    const list = this.byFile.get(normalized) ?? [];
    list.push({ ...node, filePath: normalized });
    this.byFile.set(normalized, list);
  }

  queryHotspotsForDiff(touchedFiles: readonly string[]): Array<{
    filePath: string;
    historicalIncidentCount: number;
    riskMultiplier: number;
    recentIncidents: FailureIncidentNode[];
  }> {
    return touchedFiles
      .map((f) => f.replace(/\\/g, '/'))
      .map((filePath) => {
        const incidents = this.byFile.get(filePath) ?? [];
        return {
          filePath,
          historicalIncidentCount: incidents.length,
          riskMultiplier: Math.min(3, 1 + incidents.length * 0.5),
          recentIncidents: incidents.slice(-3),
        };
      })
      .filter((entry) => entry.historicalIncidentCount > 0)
      .sort((a, b) => b.historicalIncidentCount - a.historicalIncidentCount);
  }
}

// ============================================================================
// #33: Adaptive False-Positive Feedback Loop
// ============================================================================

export interface RuleTuningSuggestion {
  ruleId: string;
  action: 'keep_strict' | 'downgrade_to_warn' | 'add_path_exclusion';
  falsePositiveRatePct: number;
  suggestedExcludedPaths: string[];
}

export function computeAdaptiveRuleTuning(
  ruleId: string,
  reactions: ReadonlyArray<{ filePath: string; reaction: 'true_positive' | 'false_positive' }>
): RuleTuningSuggestion {
  const total = reactions.length;
  const fps = reactions.filter((r) => r.reaction === 'false_positive');
  const fpRate = total === 0 ? 0 : Math.round((fps.length / total) * 10000) / 100;

  const pathCounts = new Map<string, number>();
  for (const fp of fps) {
    const dir = fp.filePath.replace(/\\/g, '/').split('/').slice(0, -1).join('/') || '.';
    pathCounts.set(dir, (pathCounts.get(dir) ?? 0) + 1);
  }

  const noisyDirs = Array.from(pathCounts.entries())
    .filter(([, count]) => count >= 2)
    .map(([dir]) => `${dir}/**`)
    .sort();

  const action: RuleTuningSuggestion['action'] =
    fpRate >= 35
      ? 'downgrade_to_warn'
      : noisyDirs.length > 0 && fpRate >= 15
        ? 'add_path_exclusion'
        : 'keep_strict';

  return {
    ruleId,
    action,
    falsePositiveRatePct: fpRate,
    suggestedExcludedPaths: noisyDirs,
  };
}

// ============================================================================
// #34: Cross-Repo Architecture Boundary Enforcement
// ============================================================================

export interface ApiContractSymbol {
  method: string;
  path: string;
  requiredFields: string[];
}

export function evaluateCrossRepoContracts(
  publishedBaseline: readonly ApiContractSymbol[],
  proposedSnapshot: readonly ApiContractSymbol[]
): { compatible: boolean; breakingChanges: string[] } {
  const proposedMap = new Map(proposedSnapshot.map((s) => [`${s.method.toUpperCase()} ${s.path}`, s]));
  const breakingChanges: string[] = [];

  for (const base of publishedBaseline) {
    const key = `${base.method.toUpperCase()} ${base.path}`;
    const next = proposedMap.get(key);
    if (!next) {
      breakingChanges.push(`Removed consumer-bound API contract endpoint: ${key}`);
      continue;
    }
    for (const field of next.requiredFields) {
      if (!base.requiredFields.includes(field)) {
        breakingChanges.push(`Added new required field "${field}" on ${key} (breaks existing SDK clients)`);
      }
    }
  }

  return {
    compatible: breakingChanges.length === 0,
    breakingChanges: breakingChanges.sort(),
  };
}

// ============================================================================
// #35: Team-Calibrated Merge Confidence Score (Empirical Brier Calibration)
// ============================================================================

export function calibrateMergeConfidenceScore(
  rawScore: number,
  historicalOutcomes: ReadonlyArray<{ predictedScore: number; rolledBack: boolean }>
): { calibratedScore: number; brierScore: number; sampleSize: number } {
  if (historicalOutcomes.length === 0) {
    return { calibratedScore: Math.round(rawScore), brierScore: 0, sampleSize: 0 };
  }

  let brierSum = 0;
  let actualSafeSum = 0;
  let predictedSafeSum = 0;

  for (const item of historicalOutcomes) {
    const pSafe = Math.max(0, Math.min(1, item.predictedScore / 100));
    const ySafe = item.rolledBack ? 0 : 1;
    brierSum += (pSafe - ySafe) ** 2;
    actualSafeSum += ySafe;
    predictedSafeSum += pSafe;
  }

  const n = historicalOutcomes.length;
  const brierScore = Math.round((brierSum / n) * 10000) / 10000;
  const biasRatio = predictedSafeSum > 0 ? actualSafeSum / predictedSafeSum : 1;
  const dampedMultiplier = Math.max(0.7, Math.min(1.1, 0.5 + 0.5 * biasRatio));
  const calibratedScore = Math.max(0, Math.min(100, Math.round(rawScore * dampedMultiplier)));

  return { calibratedScore, brierScore, sampleSize: n };
}

// ============================================================================
// #36: Golden Test Pattern Library per Repository
// ============================================================================

export interface RepoTestConventions {
  framework: 'vitest' | 'jest' | 'pytest' | 'go' | 'cargo';
  assertionStyle: 'expect' | 'assert';
  mockUtility: string;
  placementConvention: 'co-located' | '__tests__' | 'tests';
}

export function extractRepoTestConventions(sampleTestPaths: readonly string[], sampleCode: string): RepoTestConventions {
  const isVitest = /from ['"]vitest['"]/.test(sampleCode);
  const isPytest = sampleTestPaths.some((p) => p.endsWith('.py'));
  const isGo = sampleTestPaths.some((p) => p.endsWith('_test.go'));
  const isCargo = sampleTestPaths.some((p) => p.endsWith('.rs'));

  const framework: RepoTestConventions['framework'] = isVitest
    ? 'vitest'
    : isPytest
      ? 'pytest'
      : isGo
        ? 'go'
        : isCargo
          ? 'cargo'
          : 'jest';

  const placementConvention: RepoTestConventions['placementConvention'] = sampleTestPaths.some((p) =>
    p.includes('__tests__/')
  )
    ? '__tests__'
    : sampleTestPaths.some((p) => p.startsWith('tests/'))
      ? 'tests'
      : 'co-located';

  return {
    framework,
    assertionStyle: isPytest || isGo || isCargo ? 'assert' : 'expect',
    mockUtility: isVitest ? 'vi.spyOn / vi.fn' : framework === 'jest' ? 'jest.spyOn / jest.fn' : 'unittest.mock',
    placementConvention,
  };
}

// ============================================================================
// #37: Dual-Custody Approver Graph (CODEOWNERS++)
// ============================================================================

export interface CustodianRule {
  pattern: string;
  custodians: string[];
  minApprovals: number;
  slaHours: number;
}

export function evaluateDualCustodyApprovals(
  touchedFiles: readonly string[],
  rules: readonly CustodianRule[],
  approvers: readonly string[]
): { satisfied: boolean; missingCustodians: Array<{ file: string; required: string[]; minApprovals: number }> } {
  const approverSet = new Set(approvers.map((a) => a.toLowerCase()));
  const missingCustodians: Array<{ file: string; required: string[]; minApprovals: number }> = [];

  for (const rawFile of touchedFiles) {
    const file = rawFile.replace(/\\/g, '/');
    for (const rule of rules) {
      const regex = new RegExp(`^${rule.pattern.replace(/\./g, '\\.').replace(/\*\*/g, '.*').replace(/\*/g, '[^/]*')}$`);
      if (!regex.test(file)) continue;

      const matchedApprovals = rule.custodians.filter((c) => approverSet.has(c.toLowerCase())).length;
      if (matchedApprovals < rule.minApprovals) {
        missingCustodians.push({
          file,
          required: rule.custodians,
          minApprovals: rule.minApprovals,
        });
      }
    }
  }

  return {
    satisfied: missingCustodians.length === 0,
    missingCustodians,
  };
}

// ============================================================================
// #38: Private Org Package Allowlist & Registry Mirror Guard
// ============================================================================

export function evaluateOrgPackagePolicy(
  requestedPackages: ReadonlyArray<{ name: string; registryUrl?: string }>,
  policy: { allowlist: readonly string[]; requiredRegistryPrefix?: string; blockUnlisted: boolean }
): { allowed: boolean; violations: string[] } {
  const allowedSet = new Set(policy.allowlist.map((p) => p.toLowerCase()));
  const violations: string[] = [];

  for (const pkg of requestedPackages) {
    if (policy.blockUnlisted && !allowedSet.has(pkg.name.toLowerCase())) {
      violations.push(`Package "${pkg.name}" is not in the organization approved allowlist`);
    }
    if (
      policy.requiredRegistryPrefix &&
      pkg.registryUrl &&
      !pkg.registryUrl.startsWith(policy.requiredRegistryPrefix)
    ) {
      violations.push(
        `Package "${pkg.name}" resolved from "${pkg.registryUrl}" outside required mirror "${policy.requiredRegistryPrefix}"`
      );
    }
  }

  return { allowed: violations.length === 0, violations };
}

// ============================================================================
// #39: Longitudinal AI-Code Hygiene Ledger
// ============================================================================

export interface HygienePeriodSnapshot {
  period: string;
  aiPrCount: number;
  escapedDefects: number;
  blockedSecurityIssues: number;
  avgCoveragePct: number;
}

export function buildLongitudinalHygieneReport(snapshots: readonly HygienePeriodSnapshot[]): {
  periods: number;
  latestEscapeRatePct: number;
  escapeRateTrendDeltaPct: number;
  totalSecurityIssuesBlocked: number;
  avgCoveragePct: number;
} {
  if (snapshots.length === 0) {
    return {
      periods: 0,
      latestEscapeRatePct: 0,
      escapeRateTrendDeltaPct: 0,
      totalSecurityIssuesBlocked: 0,
      avgCoveragePct: 0,
    };
  }

  const escapeRate = (s: HygienePeriodSnapshot): number =>
    s.aiPrCount === 0 ? 0 : Math.round((s.escapedDefects / s.aiPrCount) * 10000) / 100;

  const firstRate = escapeRate(snapshots[0]);
  const lastRate = escapeRate(snapshots[snapshots.length - 1]);
  const totalSecurityIssuesBlocked = snapshots.reduce((sum, s) => sum + s.blockedSecurityIssues, 0);
  const avgCoveragePct =
    Math.round(
      (snapshots.reduce((sum, s) => sum + s.avgCoveragePct, 0) / snapshots.length) * 100
    ) / 100;

  return {
    periods: snapshots.length,
    latestEscapeRatePct: lastRate,
    escapeRateTrendDeltaPct: Math.round((lastRate - firstRate) * 100) / 100,
    totalSecurityIssuesBlocked,
    avgCoveragePct,
  };
}

// ============================================================================
// #40: Multi-Org Policy Inheritance with Locked Corporate Invariants (`final: true`)
// ============================================================================

export interface HierarchicalPolicyRule extends StarterPolicyRuleSpec {
  final?: boolean;
}

export function resolvePolicyHierarchy(
  parentOrgRules: readonly HierarchicalPolicyRule[],
  repoOverrideRules: readonly HierarchicalPolicyRule[]
): { effectiveRules: HierarchicalPolicyRule[]; rejectedOverrides: string[]; hierarchyChecksum: string } {
  const effectiveMap = new Map<string, HierarchicalPolicyRule>();
  const lockedIds = new Set<string>();
  const rejectedOverrides: string[] = [];

  for (const rule of parentOrgRules) {
    effectiveMap.set(rule.id, rule);
    if (rule.final) lockedIds.add(rule.id);
  }

  for (const override of repoOverrideRules) {
    if (lockedIds.has(override.id)) {
      rejectedOverrides.push(
        `Repository override rejected: parent corporate invariant "${override.id}" is marked final`
      );
      continue;
    }
    effectiveMap.set(override.id, override);
  }

  const effectiveRules = Array.from(effectiveMap.values()).sort((a, b) => a.id.localeCompare(b.id));
  return {
    effectiveRules,
    rejectedOverrides,
    hierarchyChecksum: sha256OfJson({ effectiveRules }),
  };
}
