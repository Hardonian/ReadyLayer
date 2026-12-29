/**
 * Radical Explainability Engine
 * Covers Roadmap Items: #22, #23, #24, #25, #26, #27, #29, #30
 */

import { sha256OfJson } from '../provenance';
import type { CanonicalFinding } from '../provenance/evidence-formats';
import type { StarterPolicyRuleSpec } from '../policy/starter-packs';

// ============================================================================
// #22: "Why Was I Blocked?" Interactive Causal Graph (DAG)
// ============================================================================

export interface CausalNode {
  id: string;
  kind: 'diff_hunk' | 'rule' | 'policy_pack' | 'waiver' | 'verdict';
  label: string;
  metadata?: Record<string, unknown>;
}

export interface CausalEdge {
  from: string;
  to: string;
  relation: 'triggered' | 'governed_by' | 'checked_against' | 'resulted_in';
}

export interface DecisionCausalGraph {
  decisionHash: string;
  policyVersionHash: string;
  blocked: boolean;
  nodes: CausalNode[];
  edges: CausalEdge[];
}

export function buildDecisionCausalGraph(input: {
  decisionHash: string;
  policyVersionHash: string;
  policyPackName: string;
  blocked: boolean;
  findings: readonly CanonicalFinding[];
  waivedRuleIds?: readonly string[];
}): DecisionCausalGraph {
  const nodes: CausalNode[] = [];
  const edges: CausalEdge[] = [];
  const seenNodes = new Set<string>();
  const waivedSet = new Set(input.waivedRuleIds ?? []);

  const addNode = (node: CausalNode): void => {
    if (!seenNodes.has(node.id)) {
      seenNodes.add(node.id);
      nodes.push(node);
    }
  };

  const policyNodeId = `policy:${input.policyVersionHash.slice(0, 12)}`;
  const verdictNodeId = `verdict:${input.decisionHash.slice(0, 12)}`;
  addNode({
    id: policyNodeId,
    kind: 'policy_pack',
    label: `${input.policyPackName} (${input.policyVersionHash.slice(0, 10)})`,
  });
  addNode({
    id: verdictNodeId,
    kind: 'verdict',
    label: input.blocked ? 'BLOCKED' : 'PASSED',
    metadata: { decisionHash: input.decisionHash },
  });

  for (const f of input.findings) {
    const hunkId = `hunk:${f.file}:${f.line}`;
    const ruleId = `rule:${f.ruleId}`;
    addNode({ id: hunkId, kind: 'diff_hunk', label: `${f.file}:${f.line}` });
    addNode({
      id: ruleId,
      kind: 'rule',
      label: `${f.ruleId} [${f.severity.toUpperCase()}]`,
      metadata: { message: f.message },
    });

    edges.push({ from: hunkId, to: ruleId, relation: 'triggered' });
    edges.push({ from: ruleId, to: policyNodeId, relation: 'governed_by' });

    if (waivedSet.has(f.ruleId)) {
      const waiverId = `waiver:${f.ruleId}`;
      addNode({ id: waiverId, kind: 'waiver', label: `Waiver active for ${f.ruleId}` });
      edges.push({ from: ruleId, to: waiverId, relation: 'checked_against' });
      edges.push({ from: waiverId, to: verdictNodeId, relation: 'resulted_in' });
    }
  }

  edges.push({ from: policyNodeId, to: verdictNodeId, relation: 'resulted_in' });
  return {
    decisionHash: input.decisionHash,
    policyVersionHash: input.policyVersionHash,
    blocked: input.blocked,
    nodes,
    edges,
  };
}

// ============================================================================
// #23: Counterfactual Policy Simulator ("What-If Slider")
// ============================================================================

export interface HistoricalRunRecord {
  runId: string;
  prNumber: number;
  currentlyBlocked: boolean;
  criticalCount: number;
  highCount: number;
  mediumCount: number;
  lowCount: number;
  coveragePct: number;
  blastRadiusScore: number;
}

export interface CounterfactualThresholds {
  blockOnHigh: boolean;
  blockOnMedium: boolean;
  minCoveragePct: number;
  maxBlastRadiusScore: number;
}

export interface CounterfactualSimulationResult {
  totalRuns: number;
  currentlyBlockedCount: number;
  simulatedBlockedCount: number;
  newlyBlockedPrs: number[];
  newlyUnblockedPrs: number[];
  deltaBlocked: number;
}

export function simulateCounterfactualPolicy(
  runs: readonly HistoricalRunRecord[],
  thresholds: CounterfactualThresholds
): CounterfactualSimulationResult {
  const newlyBlockedPrs: number[] = [];
  const newlyUnblockedPrs: number[] = [];
  let currentlyBlockedCount = 0;
  let simulatedBlockedCount = 0;

  for (const run of runs) {
    if (run.currentlyBlocked) currentlyBlockedCount += 1;

    const wouldBlock =
      run.criticalCount > 0 ||
      (thresholds.blockOnHigh && run.highCount > 0) ||
      (thresholds.blockOnMedium && run.mediumCount > 0) ||
      run.coveragePct < thresholds.minCoveragePct ||
      run.blastRadiusScore > thresholds.maxBlastRadiusScore;

    if (wouldBlock) simulatedBlockedCount += 1;
    if (!run.currentlyBlocked && wouldBlock) newlyBlockedPrs.push(run.prNumber);
    if (run.currentlyBlocked && !wouldBlock) newlyUnblockedPrs.push(run.prNumber);
  }

  return {
    totalRuns: runs.length,
    currentlyBlockedCount,
    simulatedBlockedCount,
    newlyBlockedPrs: newlyBlockedPrs.sort((a, b) => a - b),
    newlyUnblockedPrs: newlyUnblockedPrs.sort((a, b) => a - b),
    deltaBlocked: simulatedBlockedCount - currentlyBlockedCount,
  };
}

// ============================================================================
// #24: Plain-English Remediation Cards
// ============================================================================

export interface RemediationCard {
  ruleId: string;
  severity: CanonicalFinding['severity'];
  location: string;
  whatBroke: string;
  failureScenario: string;
  recommendedFix: string;
  waiverRequestUrl: string;
}

export function buildRemediationCard(
  finding: CanonicalFinding,
  options: { repoId: string; baseUrl?: string }
): RemediationCard {
  const baseUrl = (options.baseUrl || 'https://readylayer.io').replace(/\/$/, '');
  const scenarioBySeverity: Record<CanonicalFinding['severity'], string> = {
    critical: 'Direct production security breach, data exposure, or remote code execution risk.',
    high: 'High-likelihood production outage, privilege boundary weakness, or silent data corruption.',
    medium: 'Maintainability regression or edge-case runtime failure under load.',
    low: 'Code hygiene drift that degrades review velocity over time.',
  };

  const waiverParams = new URLSearchParams({
    repo: options.repoId,
    rule: finding.ruleId,
    file: finding.file,
  });

  return {
    ruleId: finding.ruleId,
    severity: finding.severity,
    location: `${finding.file}:${finding.line}`,
    whatBroke: finding.message,
    failureScenario: scenarioBySeverity[finding.severity],
    recommendedFix: finding.fix ?? 'Refactor the flagged expression to satisfy policy invariants.',
    waiverRequestUrl: `${baseUrl}/dashboard/waivers/new?${waiverParams.toString()}`,
  };
}

// ============================================================================
// #25: Rule Provenance & False-Positive Confidence Meter
// ============================================================================

export interface RulePrecisionMetrics {
  ruleId: string;
  totalTriggers: number;
  confirmedBugs: number;
  falsePositives: number;
  precisionPct: number;
  medianFixMinutes: number;
  confidenceBand: 'HIGH' | 'MEDIUM' | 'NEEDS_TUNING';
}

export function computeRulePrecisionMetrics(
  ruleId: string,
  events: ReadonlyArray<{ outcome: 'confirmed_bug' | 'false_positive'; fixMinutes?: number }>
): RulePrecisionMetrics {
  const confirmedBugs = events.filter((e) => e.outcome === 'confirmed_bug').length;
  const falsePositives = events.filter((e) => e.outcome === 'false_positive').length;
  const totalTriggers = events.length;
  const precisionPct =
    totalTriggers === 0 ? 100 : Math.round((confirmedBugs / totalTriggers) * 10000) / 100;

  const fixTimes = events
    .map((e) => e.fixMinutes)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    .sort((a, b) => a - b);
  const medianFixMinutes =
    fixTimes.length === 0 ? 0 : fixTimes[Math.floor(fixTimes.length / 2)];

  const confidenceBand: RulePrecisionMetrics['confidenceBand'] =
    precisionPct >= 90 ? 'HIGH' : precisionPct >= 75 ? 'MEDIUM' : 'NEEDS_TUNING';

  return {
    ruleId,
    totalTriggers,
    confirmedBugs,
    falsePositives,
    precisionPct,
    medianFixMinutes,
    confidenceBand,
  };
}

// ============================================================================
// #26: Signed Waiver Audit Trail & Expiry Countdown
// ============================================================================

export interface WaiverAuditCard {
  waiverId: string;
  ruleId: string;
  approvedBy: string;
  justification: string;
  commitSha: string;
  signatureVerified: boolean;
  expired: boolean;
  remainingHours: number;
}

export function buildWaiverAuditCard(input: {
  waiverId: string;
  ruleId: string;
  approvedBy: string;
  justification: string;
  commitSha: string;
  signatureVerified: boolean;
  expiresAtIso: string;
  nowMs?: number;
}): WaiverAuditCard {
  const now = input.nowMs ?? Date.now();
  const expiresMs = Date.parse(input.expiresAtIso);
  const deltaMs = Number.isFinite(expiresMs) ? expiresMs - now : -1;
  const expired = deltaMs <= 0;
  const remainingHours = expired ? 0 : Math.round((deltaMs / 3_600_000) * 10) / 10;

  return {
    waiverId: input.waiverId,
    ruleId: input.ruleId,
    approvedBy: input.approvedBy,
    justification: input.justification,
    commitSha: input.commitSha,
    signatureVerified: input.signatureVerified,
    expired,
    remainingHours,
  };
}

// ============================================================================
// #27: Side-by-Side Policy Version Diff Viewer
// ============================================================================

export interface PolicyVersionDiff {
  added: StarterPolicyRuleSpec[];
  removed: StarterPolicyRuleSpec[];
  changed: Array<{
    ruleId: string;
    before: StarterPolicyRuleSpec;
    after: StarterPolicyRuleSpec;
    stricter: boolean;
  }>;
  diffHash: string;
}

const SEVERITY_RANK: Record<StarterPolicyRuleSpec['severity'], number> = {
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

export function diffPolicyPackVersions(
  beforeRules: readonly StarterPolicyRuleSpec[],
  afterRules: readonly StarterPolicyRuleSpec[]
): PolicyVersionDiff {
  const beforeMap = new Map(beforeRules.map((r) => [r.id, r]));
  const afterMap = new Map(afterRules.map((r) => [r.id, r]));

  const added: StarterPolicyRuleSpec[] = [];
  const removed: StarterPolicyRuleSpec[] = [];
  const changed: PolicyVersionDiff['changed'] = [];

  for (const [id, rule] of afterMap.entries()) {
    const prev = beforeMap.get(id);
    if (!prev) {
      added.push(rule);
    } else if (
      prev.severity !== rule.severity ||
      prev.action !== rule.action ||
      prev.description !== rule.description
    ) {
      const stricter =
        SEVERITY_RANK[rule.severity] > SEVERITY_RANK[prev.severity] ||
        (prev.action === 'warn' && rule.action === 'block');
      changed.push({ ruleId: id, before: prev, after: rule, stricter });
    }
  }

  for (const [id, rule] of beforeMap.entries()) {
    if (!afterMap.has(id)) {
      removed.push(rule);
    }
  }

  added.sort((a, b) => a.id.localeCompare(b.id));
  removed.sort((a, b) => a.id.localeCompare(b.id));
  changed.sort((a, b) => a.ruleId.localeCompare(b.ruleId));

  return {
    added,
    removed,
    changed,
    diffHash: sha256OfJson({ added, removed, changed }),
  };
}

// ============================================================================
// #29: Audit-Ready Plain-Language Compliance Narrative Generator
// ============================================================================

export function generateComplianceNarrative(input: {
  organizationName: string;
  framework: 'SOC2_CC8_1' | 'ISO_42001' | 'EU_AI_ACT';
  periodLabel: string;
  totalPrsEvaluated: number;
  blockedPrs: number;
  waivedPrs: number;
  sampleDecisionHashes: readonly string[];
}): string {
  const controlName =
    input.framework === 'SOC2_CC8_1'
      ? 'SOC 2 Type II (CC8.1 Change Management)'
      : input.framework === 'ISO_42001'
        ? 'ISO/IEC 42001 (AI Management System Controls)'
        : 'EU AI Act (Article 12 Record-Keeping & Oversight)';

  const cited = input.sampleDecisionHashes
    .slice(0, 5)
    .map((h) => `\`${h.slice(0, 16)}\``)
    .join(', ');

  return [
    `## ${controlName} — Governance Attestation Narrative`,
    `During **${input.periodLabel}**, **${input.organizationName}** enforced deterministic pre-merge governance across **${input.totalPrsEvaluated}** pull request(s) via ReadyLayer.`,
    `- **${input.blockedPrs}** pull request(s) violating security, supply-chain, or Tier-0 perimeter invariants were deterministically blocked prior to merge.`,
    `- **${input.waivedPrs}** exception(s) were granted via cryptographically signed, time-bounded waivers.`,
    `- Representative verifiable \`decision_hash\` evidence citations: ${cited || 'None recorded in period'}.`,
  ].join('\n');
}

// ============================================================================
// #30: Explainable AI-Authorship Confidence Breakdown
// ============================================================================

export interface AiAuthorshipExplanation {
  confidence: number; // 0..1
  classification: 'verified_agent' | 'likely_ai_assisted' | 'human_authored';
  signals: Array<{ source: string; weight: number; detail: string }>;
}

export function explainAiAuthorshipSignals(input: {
  hasSignedAgentTrailer: boolean;
  hasMcpSessionReceipt: boolean;
  commitMessageMentionsAi: boolean;
  hasGeneratedHeaderComment: boolean;
}): AiAuthorshipExplanation {
  const signals: AiAuthorshipExplanation['signals'] = [];
  let confidence = 0;

  if (input.hasSignedAgentTrailer) {
    signals.push({
      source: 'git_trailer',
      weight: 0.55,
      detail: 'Cryptographically signed ReadyLayer-Agent commit trailer present',
    });
    confidence += 0.55;
  }
  if (input.hasMcpSessionReceipt) {
    signals.push({
      source: 'mcp_receipt',
      weight: 0.45,
      detail: 'Verified ReadyLayer MCP preflight/post-edit tool receipt recorded',
    });
    confidence += 0.45;
  }
  if (input.commitMessageMentionsAi) {
    signals.push({
      source: 'commit_metadata',
      weight: 0.25,
      detail: 'Commit metadata references an AI coding assistant',
    });
    confidence += 0.25;
  }
  if (input.hasGeneratedHeaderComment) {
    signals.push({
      source: 'source_marker',
      weight: 0.2,
      detail: 'File contains explicit AI-generated marker comment',
    });
    confidence += 0.2;
  }

  confidence = Math.min(1, Math.round(confidence * 100) / 100);
  const classification: AiAuthorshipExplanation['classification'] =
    input.hasSignedAgentTrailer || input.hasMcpSessionReceipt
      ? 'verified_agent'
      : confidence >= 0.4
        ? 'likely_ai_assisted'
        : 'human_authored';

  return { confidence, classification, signals };
}
