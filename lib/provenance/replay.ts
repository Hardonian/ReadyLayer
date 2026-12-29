/**
 * Deterministic Decision Replay Engine (#21)
 *
 * Saves canonical decision snapshots and replays them from pinned policy + file
 * inputs to prove byte-for-byte `policy_version_hash` and `decision_hash` parity.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { z } from 'zod';
import { sha256OfText, stableStringify } from '../provenance';
import {
  computeDecisionHash,
  sortFindingsDeterministically,
  type CanonicalFinding,
} from './evidence-formats';
import { StaticAnalysisService } from '../../services/static-analysis';

export const DecisionSnapshotSchema = z.object({
  schemaVersion: z.literal('1.0.0'),
  createdAt: z.string().min(1),
  policySource: z.string().min(1),
  policy_version_hash: z.string().regex(/^[a-f0-9]{64}$/i),
  decision_hash: z.string().regex(/^[a-f0-9]{64}$/i),
  blocked: z.boolean(),
  score: z.number().min(0).max(100),
  rulesFired: z.array(z.string()),
  files: z.array(
    z.object({
      path: z.string().min(1),
      sha256: z.string().regex(/^[a-f0-9]{64}$/i),
      content: z.string(),
    })
  ),
  findings: z.array(
    z.object({
      ruleId: z.string().min(1),
      severity: z.enum(['critical', 'high', 'medium', 'low']),
      file: z.string().min(1),
      line: z.number().int().min(1),
      column: z.number().int().min(1).optional(),
      message: z.string(),
      fix: z.string().optional(),
    })
  ),
});

export type DecisionSnapshot = z.infer<typeof DecisionSnapshotSchema>;

export interface ReplayVerificationResult {
  verified: boolean;
  expectedDecisionHash: string;
  recomputedDecisionHash: string;
  expectedPolicyHash: string;
  recomputedPolicyHash: string;
  fileIntegrityVerified: boolean;
  mismatches: string[];
  findingsCount: number;
  blocked: boolean;
  score: number;
}

/**
 * Create a self-contained, deterministically hashed decision snapshot.
 */
export function createDecisionSnapshot(options: {
  policySource: string;
  files: ReadonlyArray<{ path: string; content: string }>;
  findings: readonly CanonicalFinding[];
  blocked: boolean;
  score: number;
}): DecisionSnapshot {
  const normalizedFiles = [...options.files]
    .map((f) => ({
      path: f.path.replace(/\\/g, '/'),
      sha256: sha256OfText(f.content),
      content: f.content,
    }))
    .sort((a, b) => a.path.localeCompare(b.path));

  const sortedFindings = sortFindingsDeterministically(options.findings);
  const rulesFired = [...new Set(sortedFindings.map((f) => f.ruleId))].sort();
  const policyVersionHash = sha256OfText(options.policySource);
  const decisionHash = computeDecisionHash({
    policyVersionHash,
    blocked: options.blocked,
    score: options.score,
    rulesFired,
    findings: sortedFindings,
  });

  return DecisionSnapshotSchema.parse({
    schemaVersion: '1.0.0',
    createdAt: new Date().toISOString(),
    policySource: options.policySource,
    policy_version_hash: policyVersionHash,
    decision_hash: decisionHash,
    blocked: options.blocked,
    score: options.score,
    rulesFired,
    files: normalizedFiles,
    findings: sortedFindings,
  });
}

/**
 * Persist a decision snapshot under `.readylayer/snapshots/<decision_hash>.json`.
 */
export function saveDecisionSnapshot(
  snapshot: DecisionSnapshot,
  baseDir: string = process.cwd()
): string {
  const snapshotsDir = path.join(baseDir, '.readylayer', 'snapshots');
  fs.mkdirSync(snapshotsDir, { recursive: true });
  const filePath = path.join(snapshotsDir, `${snapshot.decision_hash}.json`);
  fs.writeFileSync(filePath, `${stableStringify(snapshot)}\n`, 'utf8');
  return filePath;
}

/**
 * Load a snapshot by full path or by `decision_hash` prefix from `.readylayer/snapshots/`.
 */
export function loadDecisionSnapshot(
  hashOrPath: string,
  baseDir: string = process.cwd()
): DecisionSnapshot {
  if (fs.existsSync(hashOrPath) && fs.statSync(hashOrPath).isFile()) {
    const raw = JSON.parse(fs.readFileSync(hashOrPath, 'utf8')) as unknown;
    return DecisionSnapshotSchema.parse(raw);
  }

  const snapshotsDir = path.join(baseDir, '.readylayer', 'snapshots');
  if (!fs.existsSync(snapshotsDir)) {
    throw new Error(`No snapshots directory found at ${snapshotsDir}`);
  }

  const normalizedQuery = hashOrPath.trim().toLowerCase();
  const matches = fs
    .readdirSync(snapshotsDir)
    .filter((f) => f.endsWith('.json') && f.toLowerCase().startsWith(normalizedQuery));

  if (matches.length === 0) {
    throw new Error(`No decision snapshot matching "${hashOrPath}" found in ${snapshotsDir}`);
  }
  if (matches.length > 1) {
    throw new Error(`Ambiguous decision hash prefix "${hashOrPath}" matched ${matches.length} snapshots`);
  }

  const fullPath = path.join(snapshotsDir, matches[0]);
  const raw = JSON.parse(fs.readFileSync(fullPath, 'utf8')) as unknown;
  return DecisionSnapshotSchema.parse(raw);
}

/**
 * Deterministically re-execute static analysis + policy scoring on a snapshot
 * and verify byte-for-byte `policy_version_hash` and `decision_hash` parity.
 */
export async function replayDecisionSnapshot(
  snapshot: DecisionSnapshot
): Promise<ReplayVerificationResult> {
  const mismatches: string[] = [];

  // 1. Verify policy hash integrity
  const recomputedPolicyHash = sha256OfText(snapshot.policySource);
  if (recomputedPolicyHash !== snapshot.policy_version_hash) {
    mismatches.push(
      `policy_version_hash mismatch: expected ${snapshot.policy_version_hash}, got ${recomputedPolicyHash}`
    );
  }

  // 2. Verify every input file's SHA-256 integrity
  let fileIntegrityVerified = true;
  for (const file of snapshot.files) {
    const actualSha = sha256OfText(file.content);
    if (actualSha !== file.sha256) {
      fileIntegrityVerified = false;
      mismatches.push(`File content tampered for ${file.path}`);
    }
  }

  // 3. Re-execute deterministic static analysis on exact snapshot files
  const analyzer = new StaticAnalysisService();
  const replayedFindings: CanonicalFinding[] = [];
  for (const file of snapshot.files) {
    const issues = await analyzer.analyze(file.path, file.content);
    for (const issue of issues) {
      replayedFindings.push({
        ruleId: issue.ruleId,
        severity: issue.severity,
        file: issue.file.replace(/\\/g, '/'),
        line: issue.line,
        column: issue.column,
        message: issue.message,
        fix: issue.fix,
      });
    }
  }

  const sortedFindings = sortFindingsDeterministically(replayedFindings);
  const counts = {
    critical: sortedFindings.filter((f) => f.severity === 'critical').length,
    high: sortedFindings.filter((f) => f.severity === 'high').length,
    medium: sortedFindings.filter((f) => f.severity === 'medium').length,
    low: sortedFindings.filter((f) => f.severity === 'low').length,
  };
  const blocked = counts.critical > 0 || counts.high > 0;
  const score = Math.max(
    0,
    100 - counts.critical * 20 - counts.high * 10 - counts.medium * 5 - counts.low * 2
  );
  const rulesFired = [...new Set(sortedFindings.map((f) => f.ruleId))].sort();

  const recomputedDecisionHash = computeDecisionHash({
    policyVersionHash: recomputedPolicyHash,
    blocked,
    score,
    rulesFired,
    findings: sortedFindings,
  });

  if (recomputedDecisionHash !== snapshot.decision_hash) {
    mismatches.push(
      `decision_hash mismatch: expected ${snapshot.decision_hash}, got ${recomputedDecisionHash}`
    );
  }
  if (blocked !== snapshot.blocked) {
    mismatches.push(`blocked verdict mismatch: expected ${snapshot.blocked}, got ${blocked}`);
  }
  if (score !== snapshot.score) {
    mismatches.push(`score mismatch: expected ${snapshot.score}, got ${score}`);
  }

  return {
    verified: mismatches.length === 0,
    expectedDecisionHash: snapshot.decision_hash,
    recomputedDecisionHash,
    expectedPolicyHash: snapshot.policy_version_hash,
    recomputedPolicyHash,
    fileIntegrityVerified,
    mismatches,
    findingsCount: sortedFindings.length,
    blocked,
    score,
  };
}
