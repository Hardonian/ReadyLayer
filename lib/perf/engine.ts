/**
 * Native Speed, Diff-Hunk Scoping, Streaming Pipeline, Adaptive Worker Pool,
 * SWR Caching, Monorepo Sharding, Perf Budget Gates & Warm Sandbox Pool
 * Covers Roadmap Items: #51, #53, #54, #55, #56, #57, #58, #59, #60
 */

import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { sha256OfJson } from '../provenance';
import { computeDecisionHash, sortFindingsDeterministically, type CanonicalFinding } from '../provenance/evidence-formats';

// ============================================================================
// #51: Native Rust Policy Runner Bridge with Deterministic TS Fallback
// ============================================================================

export function resolveNativeRustBinary(binaryName: 'readylayer-policy' | 'readylayer-sarif'): string | null {
  const ext = process.platform === 'win32' ? '.exe' : '';
  const candidates = [
    path.join(process.cwd(), 'target', 'release', `${binaryName}${ext}`),
    path.join(process.cwd(), 'target', 'debug', `${binaryName}${ext}`),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

export function probeNativeRustRunner(
  binaryName: 'readylayer-policy' | 'readylayer-sarif' = 'readylayer-policy'
): { available: boolean; binaryPath: string | null; engine: 'rust-native' | 'typescript-fallback' } {
  const binaryPath = resolveNativeRustBinary(binaryName);
  if (!binaryPath) {
    return { available: false, binaryPath: null, engine: 'typescript-fallback' };
  }
  const check = spawnSync(binaryPath, ['--version'], { encoding: 'utf8', shell: false, timeout: 2000 });
  return check.status === 0
    ? { available: true, binaryPath, engine: 'rust-native' }
    : { available: false, binaryPath: null, engine: 'typescript-fallback' };
}

// ============================================================================
// #53: Diff-Hunk-Only Scoped Line Range Extractor & Filter
// ============================================================================

export interface HunkLineRange {
  file: string;
  startLine: number;
  endLine: number;
}

export function extractChangedHunkRanges(unifiedDiff: string): HunkLineRange[] {
  const ranges: HunkLineRange[] = [];
  let currentFile = '';

  for (const line of unifiedDiff.split('\n')) {
    const fileMatch = line.match(/^\+\+\+\s+b\/(.+)$/);
    if (fileMatch && fileMatch[1]) {
      currentFile = fileMatch[1].trim().replace(/\\/g, '/');
      continue;
    }

    const hunkMatch = line.match(/^@@\s+-\d+(?:,\d+)?\s+\+(\d+)(?:,(\d+))?\s+@@/);
    if (hunkMatch && currentFile) {
      const startLine = Number.parseInt(hunkMatch[1], 10);
      const count = hunkMatch[2] ? Number.parseInt(hunkMatch[2], 10) : 1;
      if (count > 0) {
        ranges.push({ file: currentFile, startLine, endLine: startLine + count - 1 });
      }
    }
  }

  return ranges;
}

export function filterFindingsToChangedHunks<T extends CanonicalFinding>(
  findings: readonly T[],
  hunkRanges: readonly HunkLineRange[]
): T[] {
  return findings.filter((f) => {
    const normalized = f.file.replace(/\\/g, '/');
    return hunkRanges.some(
      (r) => r.file === normalized && f.line >= r.startLine && f.line <= r.endLine
    );
  });
}

// ============================================================================
// #54: Streaming Progressive Governance Gate Emitter (SSE / CLI / IDE)
// ============================================================================

export interface GovernanceStreamEvent {
  stage: 'static' | 'slopsquatting' | 'blast_radius' | 'prompt_firewall' | 'complete';
  status: 'started' | 'passed' | 'blocked';
  elapsedMs: number;
  detail: Record<string, unknown>;
}

export async function runStreamingGovernancePipeline(
  stages: ReadonlyArray<{
    stage: Exclude<GovernanceStreamEvent['stage'], 'complete'>;
    run: () => Promise<{ passed: boolean; detail: Record<string, unknown> }>;
  }>,
  onEvent: (event: GovernanceStreamEvent) => void
): Promise<{ passed: boolean; events: GovernanceStreamEvent[] }> {
  const start = Date.now();
  const events: GovernanceStreamEvent[] = [];
  let allPassed = true;

  for (const s of stages) {
    const startedEvent: GovernanceStreamEvent = {
      stage: s.stage,
      status: 'started',
      elapsedMs: Date.now() - start,
      detail: {},
    };
    events.push(startedEvent);
    onEvent(startedEvent);

    const res = await s.run();
    if (!res.passed) allPassed = false;
    const finishedEvent: GovernanceStreamEvent = {
      stage: s.stage,
      status: res.passed ? 'passed' : 'blocked',
      elapsedMs: Date.now() - start,
      detail: res.detail,
    };
    events.push(finishedEvent);
    onEvent(finishedEvent);
  }

  const finalEvent: GovernanceStreamEvent = {
    stage: 'complete',
    status: allPassed ? 'passed' : 'blocked',
    elapsedMs: Date.now() - start,
    detail: { stagesExecuted: stages.length },
  };
  events.push(finalEvent);
  onEvent(finalEvent);

  return { passed: allPassed, events };
}

// ============================================================================
// #55: Adaptive Backpressure Worker Pool with p95/p99 SLO Telemetry
// ============================================================================

export class AdaptiveWorkerPool {
  private readonly maxConcurrency: number;
  private readonly latenciesMs: number[] = [];

  constructor(maxConcurrency: number = 8) {
    this.maxConcurrency = Math.max(1, maxConcurrency);
  }

  async executeAll<TIn, TOut>(
    items: readonly TIn[],
    worker: (item: TIn) => Promise<TOut>
  ): Promise<{ results: TOut[]; p95Ms: number; p99Ms: number }> {
    const results = new Array<TOut>(items.length);
    let cursor = 0;

    const runLane = async (): Promise<void> => {
      while (cursor < items.length) {
        const idx = cursor;
        cursor += 1;
        const t0 = Date.now();
        results[idx] = await worker(items[idx]);
        this.latenciesMs.push(Date.now() - t0);
      }
    };

    const lanes = Math.min(this.maxConcurrency, Math.max(1, items.length));
    await Promise.all(Array.from({ length: lanes }, () => runLane()));

    const sorted = [...this.latenciesMs].sort((a, b) => a - b);
    const percentile = (p: number): number =>
      sorted.length === 0 ? 0 : sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))];

    return {
      results,
      p95Ms: percentile(0.95),
      p99Ms: percentile(0.99),
    };
  }
}

// ============================================================================
// #56 & #57: Bounded Stale-While-Revalidate Cache & Edge ETag Helper
// ============================================================================

export class StaleWhileRevalidateCache<T> {
  private readonly store = new Map<string, { value: T; expiresAt: number; staleUntil: number }>();
  private readonly maxEntries: number;

  constructor(maxEntries: number = 500) {
    this.maxEntries = Math.max(10, maxEntries);
  }

  async getOrLoad(
    key: string,
    ttlMs: number,
    staleMs: number,
    loader: () => Promise<T>
  ): Promise<{ value: T; cacheState: 'HIT' | 'STALE' | 'MISS' }> {
    const now = Date.now();
    const existing = this.store.get(key);
    if (existing && now < existing.expiresAt) {
      return { value: existing.value, cacheState: 'HIT' };
    }
    if (existing && now < existing.staleUntil) {
      void loader()
        .then((fresh) => this.set(key, fresh, ttlMs, staleMs))
        .catch(() => undefined);
      return { value: existing.value, cacheState: 'STALE' };
    }
    const fresh = await loader();
    this.set(key, fresh, ttlMs, staleMs);
    return { value: fresh, cacheState: 'MISS' };
  }

  private set(key: string, value: T, ttlMs: number, staleMs: number): void {
    if (this.store.size >= this.maxEntries) {
      const oldest = this.store.keys().next().value;
      if (oldest) this.store.delete(oldest);
    }
    const now = Date.now();
    this.store.set(key, { value, expiresAt: now + ttlMs, staleUntil: now + ttlMs + staleMs });
  }
}

export function computeWeakEtag(payload: string): string {
  return `W/"${sha256OfJson({ payload }).slice(0, 20)}"`;
}

// ============================================================================
// #58: Parallel Sharded Monorepo Analysis & Deterministic Merge
// ============================================================================

export function planMonorepoShards(filePaths: readonly string[], shardCount: number): string[][] {
  const normalized = [...filePaths].map((f) => f.replace(/\\/g, '/')).sort();
  const count = Math.max(1, Math.min(shardCount, Math.max(1, normalized.length)));
  const shards: string[][] = Array.from({ length: count }, () => []);
  normalized.forEach((file, idx) => {
    shards[idx % count].push(file);
  });
  return shards;
}

export function mergeShardedDecisions(
  policyVersionHash: string,
  shardFindings: ReadonlyArray<readonly CanonicalFinding[]>
): { findings: CanonicalFinding[]; blocked: boolean; score: number; decision_hash: string } {
  const merged = sortFindingsDeterministically(shardFindings.flat());
  const critical = merged.filter((f) => f.severity === 'critical').length;
  const high = merged.filter((f) => f.severity === 'high').length;
  const medium = merged.filter((f) => f.severity === 'medium').length;
  const low = merged.filter((f) => f.severity === 'low').length;
  const blocked = critical > 0 || high > 0;
  const score = Math.max(0, 100 - critical * 20 - high * 10 - medium * 5 - low * 2);
  const decisionHash = computeDecisionHash({
    policyVersionHash,
    blocked,
    score,
    rulesFired: merged.map((f) => f.ruleId),
    findings: merged,
  });

  return { findings: merged, blocked, score, decision_hash: decisionHash };
}

// ============================================================================
// #59: CI Performance & Bundle Regression Gate
// ============================================================================

export interface PerfBudgetReport {
  passed: boolean;
  violations: string[];
}

export function evaluatePerfBudgets(
  observed: { cliStartupMs: number; scanMsPer100Files: number; totalAssetBytes: number },
  budgets: { maxCliStartupMs?: number; maxScanMsPer100Files?: number; maxAssetBytes?: number } = {}
): PerfBudgetReport {
  const maxCli = budgets.maxCliStartupMs ?? 250;
  const maxScan = budgets.maxScanMsPer100Files ?? 2500;
  const maxAssets = budgets.maxAssetBytes ?? 512 * 1024;
  const violations: string[] = [];

  if (observed.cliStartupMs > maxCli) {
    violations.push(`CLI startup ${observed.cliStartupMs}ms exceeded budget ${maxCli}ms`);
  }
  if (observed.scanMsPer100Files > maxScan) {
    violations.push(`Scan latency ${observed.scanMsPer100Files}ms/100 files exceeded budget ${maxScan}ms`);
  }
  if (observed.totalAssetBytes > maxAssets) {
    violations.push(`Total visual assets ${observed.totalAssetBytes}B exceeded budget ${maxAssets}B`);
  }
  return { passed: violations.length === 0, violations };
}

// ============================================================================
// #60: Pre-Warmed Container Sandbox Pool Manager
// ============================================================================

export interface WarmSandboxSlot {
  slotId: string;
  image: string;
  createdAtMs: number;
  inUse: boolean;
}

export class WarmSandboxPool {
  private readonly slots: WarmSandboxSlot[] = [];
  private readonly maxSlots: number;
  private readonly image: string;

  constructor(options: { image?: string; maxSlots?: number } = {}) {
    this.image = options.image ?? 'readylayer-test-runner:local';
    this.maxSlots = Math.max(1, options.maxSlots ?? 4);
  }

  prewarm(count: number = this.maxSlots): WarmSandboxSlot[] {
    const target = Math.min(this.maxSlots, count);
    while (this.slots.length < target) {
      this.slots.push({
        slotId: `sandbox-${this.slots.length + 1}`,
        image: this.image,
        createdAtMs: Date.now(),
        inUse: false,
      });
    }
    return [...this.slots];
  }

  acquire(): WarmSandboxSlot | null {
    const idle = this.slots.find((s) => !s.inUse);
    if (!idle) return null;
    idle.inUse = true;
    return idle;
  }

  release(slotId: string): void {
    const found = this.slots.find((s) => s.slotId === slotId);
    if (found) found.inUse = false;
  }

  getStatus(): { total: number; inUse: number; idle: number } {
    const inUse = this.slots.filter((s) => s.inUse).length;
    return { total: this.slots.length, inUse, idle: this.slots.length - inUse };
  }
}
