/**
 * Interactive Terminal UI Cockpit (#64: `readylayer tui`)
 *
 * Zero-dependency ANSI terminal dashboard for inspecting findings, blast-radius
 * risk, previewing/applying autofixes, saving replay snapshots, and exporting
 * SVG Merge Confidence Certificates with vim-style keyboard controls.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { StaticAnalysisService, type Issue } from '../../services/static-analysis';
import { generateAutofixes } from '../autofix';
import { evaluateAgentBlastRadius } from '../agent-guard/blast-radius';
import { computeDecisionHash, sortFindingsDeterministically } from '../provenance/evidence-formats';
import { createDecisionSnapshot, saveDecisionSnapshot } from '../provenance/replay';
import { renderMergeConfidenceCertificateSvg } from '../cultural-artifacts/certificate-svg';
import { sha256OfText } from '../provenance';
import { IncrementalScanCache } from '../cache/incremental-scan-cache';
import { mapWithConcurrency, withTimeout } from '../utils/resilience';

export interface TuiState {
  targetDir: string;
  filesScanned: number;
  issues: Issue[];
  selectedIndex: number;
  score: number;
  blocked: boolean;
  policyVersionHash: string;
  decisionHash: string;
  statusBanner: string;
  fileContents: Map<string, string>;
}

const ANSI = {
  clear: '\x1b[2J\x1b[H',
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  cyan: '\x1b[36m',
  bgBlue: '\x1b[44m',
  white: '\x1b[37m',
};

function collectFiles(dir: string, maxFiles: number, out: string[] = []): string[] {
  if (out.length >= maxFiles) return out;
  const ignored = new Set(['node_modules', '.git', '.next', 'dist', 'build', 'coverage', 'target']);
  const exts = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.py', '.go', '.rs']);
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (out.length >= maxFiles) break;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!ignored.has(entry.name) && !entry.name.startsWith('.')) {
          collectFiles(full, maxFiles, out);
        }
      } else if (entry.isFile() && exts.has(path.extname(entry.name).toLowerCase())) {
        out.push(full);
      }
    }
  } catch {
    // Ignore unreadable dirs
  }
  return out;
}

export async function buildTuiState(targetDir: string, maxFiles: number = 250): Promise<TuiState> {
  const resolved = path.resolve(targetDir);
  const files = collectFiles(resolved, maxFiles).sort();
  const analyzer = new StaticAnalysisService();
  const policyVersionHash = sha256OfText('readylayer-default-static-policy-v1');
  const cache = new IncrementalScanCache();
  const fileContents = new Map<string, string>();

  const perFile = await mapWithConcurrency(files, 8, async (file) => {
    try {
      const content = fs.readFileSync(file, 'utf8');
      const rel = path.relative(resolved, file).replace(/\\/g, '/');
      fileContents.set(rel, content);
      const cacheKey = IncrementalScanCache.computeKey(rel, content, policyVersionHash);
      const cached = cache.get(cacheKey);
      if (cached) return cached;
      const found = await withTimeout(() => analyzer.analyze(rel, content), 10_000, `tui(${rel})`);
      cache.set(cacheKey, found);
      return found;
    } catch {
      return [];
    }
  });
  cache.flush();

  const issues = sortFindingsDeterministically(perFile.flat());
  const critical = issues.filter((i) => i.severity === 'critical').length;
  const high = issues.filter((i) => i.severity === 'high').length;
  const medium = issues.filter((i) => i.severity === 'medium').length;
  const low = issues.filter((i) => i.severity === 'low').length;
  const blocked = critical > 0 || high > 0;
  const score = Math.max(0, 100 - critical * 20 - high * 10 - medium * 5 - low * 2);
  const decisionHash = computeDecisionHash({
    policyVersionHash,
    blocked,
    score,
    rulesFired: issues.map((i) => i.ruleId),
    findings: issues,
  });

  return {
    targetDir: resolved,
    filesScanned: files.length,
    issues,
    selectedIndex: 0,
    score,
    blocked,
    policyVersionHash,
    decisionHash,
    statusBanner: 'Keys: [j/k] Navigate  [f] Autofix selected  [s] Save replay snapshot  [c] Export SVG cert  [r] Rescan  [q] Quit',
    fileContents,
  };
}

export function renderTuiFrame(state: TuiState): string {
  const verdict = state.blocked
    ? `${ANSI.red}${ANSI.bold}BLOCKED${ANSI.reset}`
    : `${ANSI.green}${ANSI.bold}PASSED${ANSI.reset}`;

  const lines: string[] = [
    `${ANSI.cyan}${ANSI.bold}╔══════════════════════════════════════════════════════════════════════════════╗${ANSI.reset}`,
    `${ANSI.cyan}${ANSI.bold}║  🛡️  ReadyLayer Governance Control Cockpit (TUI)                             ║${ANSI.reset}`,
    `${ANSI.cyan}${ANSI.bold}╚══════════════════════════════════════════════════════════════════════════════╝${ANSI.reset}`,
    `  Target: ${state.targetDir}  |  Files: ${state.filesScanned}  |  Score: ${ANSI.bold}${state.score}/100${ANSI.reset}  |  Verdict: ${verdict}`,
    `  Decision Hash: ${ANSI.dim}${state.decisionHash.slice(0, 20)}${ANSI.reset}  |  Policy Hash: ${ANSI.dim}${state.policyVersionHash.slice(0, 20)}${ANSI.reset}`,
    '',
  ];

  if (state.issues.length === 0) {
    lines.push(`  ${ANSI.green}✅ Zero policy violations detected! Repository is ready to merge.${ANSI.reset}`);
  } else {
    const windowSize = 12;
    const start = Math.max(0, Math.min(state.selectedIndex - 4, state.issues.length - windowSize));
    const visible = state.issues.slice(start, start + windowSize);

    lines.push(`  ${ANSI.bold}Findings (${state.issues.length}):${ANSI.reset}`);
    visible.forEach((issue, idx) => {
      const absoluteIdx = start + idx;
      const isSelected = absoluteIdx === state.selectedIndex;
      const sevColor =
        issue.severity === 'critical' || issue.severity === 'high'
          ? ANSI.red
          : issue.severity === 'medium'
            ? ANSI.yellow
            : ANSI.dim;
      const marker = isSelected ? `${ANSI.bgBlue}${ANSI.white} ▶ ` : '   ';
      const endReset = isSelected ? ANSI.reset : '';
      lines.push(
        `${marker}${sevColor}[${issue.severity.toUpperCase().padEnd(8)}]${ANSI.reset}${isSelected ? `${ANSI.bgBlue}${ANSI.white}` : ''} ${issue.file}:${issue.line} (${issue.ruleId}) — ${issue.message.slice(0, 65)}${endReset}`
      );
    });

    const active = state.issues[state.selectedIndex];
    if (active) {
      const blast = evaluateAgentBlastRadius([active.file]);
      lines.push(
        '',
        `  ${ANSI.bold}Selected Detail:${ANSI.reset} ${active.file}:${active.line}`,
        `  Rule: ${ANSI.cyan}${active.ruleId}${ANSI.reset}  |  Blast Radius: ${ANSI.yellow}${blast.highestTier}${ANSI.reset}`,
        `  Message: ${active.message}`,
        active.fix ? `  Fix: ${ANSI.green}${active.fix}${ANSI.reset}` : ''
      );
    }
  }

  lines.push('', `  ${ANSI.dim}${state.statusBanner}${ANSI.reset}`);
  return lines.filter((l) => l !== undefined).join('\n');
}

/**
 * Launch the interactive TUI loop (falls back cleanly to single-frame render in non-TTY).
 */
export async function launchInteractiveTui(targetDir: string = '.'): Promise<void> {
  let state = await buildTuiState(targetDir);

  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    process.stdout.write(`${renderTuiFrame(state)}\n`);
    return;
  }

  const draw = (): void => {
    process.stdout.write(`${ANSI.clear}${renderTuiFrame(state)}\n`);
  };

  draw();
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.setEncoding('utf8');

  await new Promise<void>((resolve) => {
    const cleanup = (): void => {
      try {
        process.stdin.setRawMode(false);
      } catch {
        // Ignore raw mode teardown error
      }
      process.stdin.pause();
      process.stdin.removeListener('data', onKey);
      resolve();
    };

    const onKey = async (key: string): Promise<void> => {
      if (key === 'q' || key === '\u0003') {
        cleanup();
        return;
      }

      if (key === 'j' || key === '\x1b[B') {
        if (state.issues.length > 0) {
          state.selectedIndex = Math.min(state.issues.length - 1, state.selectedIndex + 1);
        }
        draw();
        return;
      }

      if (key === 'k' || key === '\x1b[A') {
        state.selectedIndex = Math.max(0, state.selectedIndex - 1);
        draw();
        return;
      }

      if (key === 'r') {
        state = await buildTuiState(targetDir);
        state.statusBanner = '🔄 Rescan complete.';
        draw();
        return;
      }

      if (key === 's') {
        const snapshot = createDecisionSnapshot({
          policySource: 'readylayer-default-static-policy-v1',
          files: Array.from(state.fileContents.entries()).map(([p, content]) => ({ path: p, content })),
          findings: state.issues,
          blocked: state.blocked,
          score: state.score,
        });
        const saved = saveDecisionSnapshot(snapshot);
        state.statusBanner = `💾 Saved replay snapshot: ${saved}`;
        draw();
        return;
      }

      if (key === 'c') {
        const svg = renderMergeConfidenceCertificateSvg({
          repository: path.basename(state.targetDir),
          commitSha: 'HEAD',
          score: state.score,
          verdict: state.blocked ? 'BLOCKED' : 'PASSED',
          blastRadiusTier: 'TIER_2_APPLICATION',
          decisionHash: state.decisionHash,
          policyVersionHash: state.policyVersionHash,
          issuesCount: state.issues.length,
          theme: 'dark',
        });
        const outPath = path.join(state.targetDir, 'readylayer-certificate.svg');
        fs.writeFileSync(outPath, `${svg}\n`, 'utf8');
        state.statusBanner = `🏅 Exported SVG Merge Confidence Certificate to ${outPath}`;
        draw();
        return;
      }

      if (key === 'f' && state.issues[state.selectedIndex]) {
        const active = state.issues[state.selectedIndex];
        const fullPath = path.join(state.targetDir, active.file);
        const content = state.fileContents.get(active.file);
        if (content && fs.existsSync(fullPath)) {
          const fix = generateAutofixes(active.file, content, [active]);
          if (fix.changed) {
            fs.writeFileSync(fullPath, fix.patchedContent, 'utf8');
            state = await buildTuiState(targetDir);
            state.statusBanner = `✨ Applied autofix to ${active.file}:${active.line}`;
          } else {
            state.statusBanner = `ℹ️ No deterministic line autofix available for ${active.ruleId}`;
          }
        }
        draw();
      }
    };

    process.stdin.on('data', (chunk: string) => {
      void onKey(chunk);
    });
  });
}
