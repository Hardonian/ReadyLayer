/**
 * Smart Baseline Ratchet Mode (#19)
 *
 * Allows teams to adopt ReadyLayer on existing codebases with zero legacy noise:
 * snapshots existing findings by deterministic fingerprint so CI strictly blocks
 * ONLY newly introduced violations while tracking debt burn-down as old findings disappear.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { z } from 'zod';
import { sha256OfJson } from '../provenance';
import type { CanonicalFinding } from '../provenance/evidence-formats';

export const RatchetBaselineSchema = z.object({
  schemaVersion: z.literal('1.0.0'),
  createdAt: z.string().min(1),
  fingerprints: z.array(z.string().regex(/^[a-f0-9]{32}$/i)),
  totalBaselineFindings: z.number().int().min(0),
});

export type RatchetBaseline = z.infer<typeof RatchetBaselineSchema>;

export interface RatchetComparisonResult<T extends CanonicalFinding = CanonicalFinding> {
  newFindings: T[];
  suppressedLegacyFindings: T[];
  resolvedBaselineCount: number;
  baselineTotal: number;
}

/**
 * Compute a line-shift-resilient fingerprint for a finding using
 * `(file, ruleId, severity, message)` so unrelated edits elsewhere in the file
 * do not re-trigger legacy violations.
 */
export function fingerprintFinding(finding: CanonicalFinding): string {
  return sha256OfJson({
    file: finding.file.replace(/\\/g, '/'),
    ruleId: finding.ruleId,
    severity: finding.severity,
    message: finding.message.trim(),
  }).slice(0, 32);
}

/**
 * Create a baseline snapshot from existing findings.
 */
export function createRatchetBaseline(findings: readonly CanonicalFinding[]): RatchetBaseline {
  const fingerprints = [...new Set(findings.map(fingerprintFinding))].sort();
  return RatchetBaselineSchema.parse({
    schemaVersion: '1.0.0',
    createdAt: new Date().toISOString(),
    fingerprints,
    totalBaselineFindings: fingerprints.length,
  });
}

/**
 * Compare current findings against a baseline ratchet file.
 */
export function applyRatchetBaseline<T extends CanonicalFinding>(
  currentFindings: readonly T[],
  baseline: RatchetBaseline
): RatchetComparisonResult<T> {
  const baselineSet = new Set(baseline.fingerprints);
  const matchedBaseline = new Set<string>();
  const newFindings: T[] = [];
  const suppressedLegacyFindings: T[] = [];

  for (const finding of currentFindings) {
    const fp = fingerprintFinding(finding);
    if (baselineSet.has(fp)) {
      matchedBaseline.add(fp);
      suppressedLegacyFindings.push(finding);
    } else {
      newFindings.push(finding);
    }
  }

  const resolvedBaselineCount = Math.max(0, baselineSet.size - matchedBaseline.size);

  return {
    newFindings,
    suppressedLegacyFindings,
    resolvedBaselineCount,
    baselineTotal: baselineSet.size,
  };
}

export function saveRatchetBaseline(
  baseline: RatchetBaseline,
  filePath: string = path.join(process.cwd(), '.readylayer', 'baseline.json')
): string {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(baseline, null, 2)}\n`, 'utf8');
  return filePath;
}

export function loadRatchetBaseline(filePath: string): RatchetBaseline {
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
  return RatchetBaselineSchema.parse(raw);
}
