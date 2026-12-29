/**
 * AI Model Showdown Governance Benchmark Engine (#88)
 *
 * Empirically benchmarks which AI coding models and agents produce the highest
 * first-pass ReadyLayer governance pass rate, lowest defect density, lowest
 * slopsquatting rate, and safest blast-radius discipline on a team's actual repo.
 */

import { z } from 'zod';
import { sha256OfJson } from '../provenance';

export const ModelRunObservationSchema = z.object({
  runId: z.string().min(1),
  agent: z.string().min(1),
  model: z.string().min(1),
  provider: z.string().min(1).default('unknown'),
  passedFirstPass: z.boolean(),
  score: z.number().min(0).max(100),
  criticalIssues: z.number().int().min(0).default(0),
  highIssues: z.number().int().min(0).default(0),
  slopsquattingAlerts: z.number().int().min(0).default(0),
  tier0Violations: z.number().int().min(0).default(0),
  filesTouched: z.number().int().min(1).default(1),
  durationMs: z.number().min(0).default(0),
});

export type ModelRunObservation = z.infer<typeof ModelRunObservationSchema>;

export interface ModelShowdownEntry {
  rank: number;
  model: string;
  provider: string;
  agents: string[];
  totalRuns: number;
  firstPassRatePct: number;
  avgGovernanceScore: number;
  criticalDefectRatePerRun: number;
  slopsquattingRatePct: number;
  tier0BlockRatePct: number;
  compositeGovernanceIndex: number; // 0-100 deterministic composite
}

export interface ModelShowdownLeaderboard {
  schemaVersion: '1.0.0';
  totalObservations: number;
  leaderboardHash: string;
  entries: ModelShowdownEntry[];
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Deterministically aggregate AI model governance telemetry into a ranked leaderboard.
 */
export function computeModelShowdownLeaderboard(
  rawObservations: readonly ModelRunObservation[]
): ModelShowdownLeaderboard {
  const observations = rawObservations.map((obs) => ModelRunObservationSchema.parse(obs));

  const grouped = new Map<
    string,
    {
      model: string;
      provider: string;
      agents: Set<string>;
      runs: ModelRunObservation[];
    }
  >();

  for (const obs of observations) {
    const key = `${obs.provider}::${obs.model}`;
    const existing = grouped.get(key);
    if (existing) {
      existing.agents.add(obs.agent);
      existing.runs.push(obs);
    } else {
      grouped.set(key, {
        model: obs.model,
        provider: obs.provider,
        agents: new Set([obs.agent]),
        runs: [obs],
      });
    }
  }

  const rawEntries: Omit<ModelShowdownEntry, 'rank'>[] = [];
  for (const bucket of grouped.values()) {
    const n = bucket.runs.length;
    const passed = bucket.runs.filter((r) => r.passedFirstPass).length;
    const avgScore = bucket.runs.reduce((sum, r) => sum + r.score, 0) / n;
    const totalCritical = bucket.runs.reduce((sum, r) => sum + r.criticalIssues, 0);
    const runsWithSlop = bucket.runs.filter((r) => r.slopsquattingAlerts > 0).length;
    const runsWithTier0 = bucket.runs.filter((r) => r.tier0Violations > 0).length;

    const firstPassRatePct = round2((passed / n) * 100);
    const avgGovernanceScore = round2(avgScore);
    const criticalDefectRatePerRun = round2(totalCritical / n);
    const slopsquattingRatePct = round2((runsWithSlop / n) * 100);
    const tier0BlockRatePct = round2((runsWithTier0 / n) * 100);

    // Weighted composite index: 45% first-pass rate + 40% avg score + 15% supply-chain cleanliness
    const supplyChainSafety = Math.max(0, 100 - slopsquattingRatePct * 2 - tier0BlockRatePct);
    const compositeGovernanceIndex = round2(
      Math.max(
        0,
        Math.min(
          100,
          firstPassRatePct * 0.45 + avgGovernanceScore * 0.4 + supplyChainSafety * 0.15
        )
      )
    );

    rawEntries.push({
      model: bucket.model,
      provider: bucket.provider,
      agents: Array.from(bucket.agents).sort(),
      totalRuns: n,
      firstPassRatePct,
      avgGovernanceScore,
      criticalDefectRatePerRun,
      slopsquattingRatePct,
      tier0BlockRatePct,
      compositeGovernanceIndex,
    });
  }

  // Deterministic ranking: highest composite index, then firstPassRate, then avgScore, then model name
  rawEntries.sort((a, b) => {
    if (b.compositeGovernanceIndex !== a.compositeGovernanceIndex) {
      return b.compositeGovernanceIndex - a.compositeGovernanceIndex;
    }
    if (b.firstPassRatePct !== a.firstPassRatePct) {
      return b.firstPassRatePct - a.firstPassRatePct;
    }
    if (b.avgGovernanceScore !== a.avgGovernanceScore) {
      return b.avgGovernanceScore - a.avgGovernanceScore;
    }
    return a.model.localeCompare(b.model);
  });

  const entries: ModelShowdownEntry[] = rawEntries.map((entry, idx) => ({
    rank: idx + 1,
    ...entry,
  }));

  const leaderboardHash = sha256OfJson({
    schemaVersion: '1.0.0',
    totalObservations: observations.length,
    entries,
  });

  return {
    schemaVersion: '1.0.0',
    totalObservations: observations.length,
    leaderboardHash,
    entries,
  };
}
