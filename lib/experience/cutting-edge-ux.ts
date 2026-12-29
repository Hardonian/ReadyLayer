/**
 * Fun, Gamified & Cutting-Edge DX Engines
 * Covers Roadmap Items: #82, #84, #85, #86, #87, #89, #90
 */

import { classifyFileRisk, type BlastRadiusTier } from '../agent-guard/blast-radius';
import { computeDecisionHash, type CanonicalFinding } from '../provenance/evidence-formats';
import { sha256OfText } from '../provenance';

// ============================================================================
// #82: Interactive Repo Blast-Radius Treemap Builder
// ============================================================================

export interface TreemapNode {
  name: string;
  path: string;
  tier: BlastRadiusTier;
  riskWeight: number;
  aiDensityPct: number;
  coveragePct: number;
  children?: TreemapNode[];
}

export function buildBlastRadiusTreemap(
  files: ReadonlyArray<{ path: string; aiDensityPct?: number; coveragePct?: number }>
): TreemapNode {
  const byTopDir = new Map<string, TreemapNode[]>();

  for (const file of files) {
    const normalized = file.path.replace(/\\/g, '/').replace(/^\/+/, '');
    const topDir = normalized.includes('/') ? normalized.split('/')[0] : '(root)';
    const risk = classifyFileRisk(normalized);
    const leaf: TreemapNode = {
      name: normalized.split('/').pop() ?? normalized,
      path: normalized,
      tier: risk.tier,
      riskWeight: risk.riskWeight,
      aiDensityPct: file.aiDensityPct ?? 0,
      coveragePct: file.coveragePct ?? 100,
    };
    const bucket = byTopDir.get(topDir) ?? [];
    bucket.push(leaf);
    byTopDir.set(topDir, bucket);
  }

  const children: TreemapNode[] = Array.from(byTopDir.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([dir, leaves]) => {
      const sortedLeaves = leaves.sort((a, b) => a.path.localeCompare(b.path));
      const maxWeight = Math.max(...sortedLeaves.map((l) => l.riskWeight));
      const highestTier =
        sortedLeaves.find((l) => l.riskWeight === maxWeight)?.tier ?? 'TIER_3_SAFE';
      const avgAi = Math.round(
        sortedLeaves.reduce((s, l) => s + l.aiDensityPct, 0) / sortedLeaves.length
      );
      const avgCov = Math.round(
        sortedLeaves.reduce((s, l) => s + l.coveragePct, 0) / sortedLeaves.length
      );

      return {
        name: dir,
        path: dir,
        tier: highestTier,
        riskWeight: maxWeight,
        aiDensityPct: avgAi,
        coveragePct: avgCov,
        children: sortedLeaves,
      };
    });

  return {
    name: 'repository',
    path: '.',
    tier: children.some((c) => c.tier === 'TIER_0_CRITICAL')
      ? 'TIER_0_CRITICAL'
      : children.some((c) => c.tier === 'TIER_1_PERSISTENCE')
        ? 'TIER_1_PERSISTENCE'
        : 'TIER_2_APPLICATION',
    riskWeight: children.length > 0 ? Math.max(...children.map((c) => c.riskWeight)) : 0,
    aiDensityPct:
      children.length > 0
        ? Math.round(children.reduce((s, c) => s + c.aiDensityPct, 0) / children.length)
        : 0,
    coveragePct:
      children.length > 0
        ? Math.round(children.reduce((s, c) => s + c.coveragePct, 0) / children.length)
        : 100,
    children,
  };
}

// ============================================================================
// #84: PR "Time-Travel" Diff & Risk Scrubber Timeline
// ============================================================================

export interface PrCommitPoint {
  commitSha: string;
  author: string;
  timestampIso: string;
  score: number;
  coveragePct: number;
  blastRadiusScore: number;
  issuesCount: number;
  scoreDeltaFromPrev: number;
}

export function buildPrTimeTravelTimeline(
  commits: ReadonlyArray<Omit<PrCommitPoint, 'scoreDeltaFromPrev'>>
): PrCommitPoint[] {
  return commits.map((c, idx) => ({
    ...c,
    scoreDeltaFromPrev: idx === 0 ? 0 : Math.round((c.score - commits[idx - 1].score) * 100) / 100,
  }));
}

// ============================================================================
// #85: Opt-In Team Hygiene Streaks & Zero-Escape Milestones
// ============================================================================

export interface TeamHygieneSummary {
  currentCleanMergeStreak: number;
  longestCleanMergeStreak: number;
  zeroEscapeDays: number;
  milestonesUnlocked: string[];
}

export function computeTeamHygieneStreaks(
  merges: ReadonlyArray<{ passedFirstPass: boolean; escapedDefect: boolean; coveragePct: number }>
): TeamHygieneSummary {
  let currentStreak = 0;
  let longestStreak = 0;
  let zeroEscapeCount = 0;

  for (const m of merges) {
    if (m.passedFirstPass && !m.escapedDefect) {
      currentStreak += 1;
      longestStreak = Math.max(longestStreak, currentStreak);
    } else {
      currentStreak = 0;
    }
    if (!m.escapedDefect) zeroEscapeCount += 1;
  }

  const milestonesUnlocked: string[] = [];
  if (longestStreak >= 5) milestonesUnlocked.push('5-PR Clean Merge Streak');
  if (longestStreak >= 20) milestonesUnlocked.push('Ironclad 20-PR Streak');
  if (merges.length > 0 && zeroEscapeCount === merges.length) {
    milestonesUnlocked.push('Zero-Defect Escape Cohort');
  }
  if (merges.some((m) => m.coveragePct >= 95)) {
    milestonesUnlocked.push('95%+ Test Fortress');
  }

  return {
    currentCleanMergeStreak: currentStreak,
    longestCleanMergeStreak: longestStreak,
    zeroEscapeDays: zeroEscapeCount,
    milestonesUnlocked,
  };
}

// ============================================================================
// #86: Live "Governance Control Room" Kiosk Wallboard Snapshot
// ============================================================================

export function buildKioskWallboardSnapshot(input: {
  activeGatesCount: number;
  blockedToday: number;
  passedToday: number;
  avgLatencyMs: number;
  recentEvents: ReadonlyArray<{ repo: string; verdict: 'PASSED' | 'BLOCKED'; decisionHash: string }>;
}): {
  mode: 'kiosk';
  passRatePct: number;
  activeGatesCount: number;
  blockedToday: number;
  passedToday: number;
  avgLatencyMs: number;
  ticker: Array<{ repo: string; verdict: 'PASSED' | 'BLOCKED'; shortHash: string }>;
} {
  const total = input.blockedToday + input.passedToday;
  const passRatePct = total === 0 ? 100 : Math.round((input.passedToday / total) * 10000) / 100;
  return {
    mode: 'kiosk',
    passRatePct,
    activeGatesCount: input.activeGatesCount,
    blockedToday: input.blockedToday,
    passedToday: input.passedToday,
    avgLatencyMs: input.avgLatencyMs,
    ticker: input.recentEvents.slice(0, 12).map((e) => ({
      repo: e.repo,
      verdict: e.verdict,
      shortHash: e.decisionHash.slice(0, 12),
    })),
  };
}

// ============================================================================
// #87: Interactive Policy Rule Playground Live Evaluator
// ============================================================================

export function evaluatePlaygroundRule(input: {
  ruleId: string;
  pattern: string;
  severity: CanonicalFinding['severity'];
  sampleCode: string;
  filePath?: string;
}): {
  matched: boolean;
  highlights: Array<{ line: number; startCol: number; endCol: number; matchedText: string }>;
  decision_hash: string;
  policy_version_hash: string;
} {
  const regex = new RegExp(input.pattern, 'g');
  const highlights: Array<{ line: number; startCol: number; endCol: number; matchedText: string }> =
    [];
  const findings: CanonicalFinding[] = [];
  const filePath = input.filePath ?? 'playground.ts';

  input.sampleCode.split('\n').forEach((lineText, idx) => {
    regex.lastIndex = 0;
    for (const m of lineText.matchAll(regex)) {
      const startCol = (m.index ?? 0) + 1;
      const matchedText = m[0];
      highlights.push({
        line: idx + 1,
        startCol,
        endCol: startCol + matchedText.length,
        matchedText,
      });
      findings.push({
        ruleId: input.ruleId,
        severity: input.severity,
        file: filePath,
        line: idx + 1,
        column: startCol,
        message: `Playground rule ${input.ruleId} matched "${matchedText}"`,
      });
    }
  });

  const blocked =
    findings.length > 0 && (input.severity === 'critical' || input.severity === 'high');
  const policyVersionHash = sha256OfText(`${input.ruleId}:${input.pattern}:${input.severity}`);
  const decisionHash = computeDecisionHash({
    policyVersionHash,
    diffHash: sha256OfText(input.sampleCode),
    blocked,
    score: Math.max(0, 100 - findings.length * 15),
    rulesFired: findings.map((f) => f.ruleId),
    findings,
  });

  return {
    matched: highlights.length > 0,
    highlights,
    decision_hash: decisionHash,
    policy_version_hash: policyVersionHash,
  };
}

// ============================================================================
// #89: Keyboard-First Command Palette (`⌘K`) Search Index
// ============================================================================

export interface CommandPaletteItem {
  id: string;
  title: string;
  category: 'Navigation' | 'Governance' | 'Actions' | 'Security';
  href?: string;
  keywords: string[];
}

export const DEFAULT_COMMAND_PALETTE_ITEMS: CommandPaletteItem[] = [
  { id: 'nav-dashboard', title: 'Go to Governance Dashboard', category: 'Navigation', href: '/dashboard', keywords: ['home', 'overview', 'metrics'] },
  { id: 'nav-runs', title: 'Inspect Recent Governance Runs', category: 'Navigation', href: '/dashboard/runs', keywords: ['pr', 'pipeline', 'runs'] },
  { id: 'nav-policies', title: 'Manage Policy Packs & Rules', category: 'Governance', href: '/dashboard/policies', keywords: ['rules', 'yaml', 'packs'] },
  { id: 'nav-waivers', title: 'Review Signed Waivers & Expiry', category: 'Governance', href: '/dashboard/waivers', keywords: ['exceptions', 'expiry'] },
  { id: 'nav-evidence', title: 'Browse Cryptographic Evidence Bundles', category: 'Security', href: '/dashboard/evidence', keywords: ['sarif', 'in-toto', 'audit'] },
  { id: 'nav-verify', title: 'Verify Decision Hash / Attestation Offline', category: 'Security', href: '/verify', keywords: ['replay', 'hash', 'proof'] },
  { id: 'nav-sandbox', title: 'Open Instant Diff & Chaos Guard Sandbox', category: 'Actions', href: '/dashboard/runs/sandbox', keywords: ['chaos', 'simulate', 'test'] },
  { id: 'nav-live', title: 'Open Live Governance Control Room', category: 'Actions', href: '/dashboard/live', keywords: ['kiosk', 'wallboard', 'stream'] },
];

export function searchCommandPalette(
  query: string,
  items: readonly CommandPaletteItem[] = DEFAULT_COMMAND_PALETTE_ITEMS
): CommandPaletteItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...items];
  return items.filter(
    (item) =>
      item.title.toLowerCase().includes(q) ||
      item.category.toLowerCase().includes(q) ||
      item.keywords.some((k) => k.toLowerCase().includes(q))
  );
}

// ============================================================================
// #90: "Ask My Governance Ledger" Cited Natural-Language Q&A Engine
// ============================================================================

export interface LedgerAuditRecord {
  decisionHash: string;
  repository: string;
  prNumber: number;
  verdict: 'PASSED' | 'BLOCKED' | 'WAIVED';
  reason: string;
  timestampIso: string;
}

export function queryGovernanceLedger(
  question: string,
  records: readonly LedgerAuditRecord[]
): {
  answer: string;
  matchedCount: number;
  citations: Array<{ decisionHash: string; repository: string; prNumber: number; verdict: string }>;
} {
  const q = question.toLowerCase();
  const wantsBlocked = /\b(block|fail|reject|violation)\b/.test(q);
  const wantsWaived = /\b(waiv|bypass|override|exception)\b/.test(q);
  const wantsCoverage = /\b(coverage|test)\b/.test(q);
  const wantsRls = /\b(rls|tenant|security|secret)\b/.test(q);

  const matched = records.filter((rec) => {
    if (wantsWaived && rec.verdict !== 'WAIVED') return false;
    if (wantsBlocked && !wantsWaived && rec.verdict !== 'BLOCKED') return false;
    if (wantsCoverage && !/coverage|test/i.test(rec.reason)) return false;
    if (wantsRls && !/rls|tenant|secret|security|sql/i.test(rec.reason)) return false;
    return true;
  });

  const citations = matched.slice(0, 10).map((m) => ({
    decisionHash: m.decisionHash,
    repository: m.repository,
    prNumber: m.prNumber,
    verdict: m.verdict,
  }));

  const answer =
    matched.length === 0
      ? `No governance ledger entries matched "${question}".`
      : `Found ${matched.length} matching governance record(s): ${matched
          .slice(0, 3)
          .map((m) => `${m.repository}#${m.prNumber} (${m.verdict}, hash ${m.decisionHash.slice(0, 12)})`)
          .join('; ')}.`;

  return { answer, matchedCount: matched.length, citations };
}
