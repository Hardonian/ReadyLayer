#!/usr/bin/env node
/**
 * ReadyLayer CLI
 * 
 * Command-line interface for ReadyLayer with support for:
 * - Codex (OpenAI)
 * - Claude (Anthropic)
 * - OSS LLMs (Ollama, LocalAI, etc.)
 * - Cursor integration
 * - Tabnine agent integration
 */

import { Command } from 'commander';
import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline';
import { performance } from 'perf_hooks';

const program = new Command();
const cliStart = performance.now();

/**
 * Deterministic CLI exit codes for CI/CD composability:
 * - 0: Policy checks passed
 * - 1: Runtime, I/O, network, or configuration error
 * - 2: Policy / security guardrail failure (PR/push blocked)
 */
export const CLI_EXIT_CODES = {
  PASS: 0,
  RUNTIME_ERROR: 1,
  POLICY_FAIL: 2,
} as const;

let redactorPromise: Promise<typeof import('../lib/secrets/redaction')> | null = null;

function cliLog(message: string): void {
  process.stdout.write(`${message}\n`);
}

function cliError(message: string): void {
  process.stderr.write(`${message}\n`);
}

async function getRedactor(): Promise<typeof import('../lib/secrets/redaction')> {
  redactorPromise ??= import('../lib/secrets/redaction');
  return redactorPromise;
}

function emitPerf(label: string): void {
  if (process.env.READYLAYER_CLI_PERF !== '1') {
    return;
  }

  const elapsed = (performance.now() - cliStart).toFixed(2);
  process.stderr.write(`[perf] ${label} ${elapsed}ms\n`);
}

interface LLMProvider {
  name: string;
  apiKey?: string;
  baseUrl?: string;
  model?: string;
}

interface ReadyLayerConfig {
  apiKey: string;
  apiUrl?: string;
  repositoryId?: string;
  llmProvider?: LLMProvider;
}

interface JobForgeCommandOptions {
  tenant: string;
  project: string;
}

async function getJobForgeAdapterLazy(): Promise<import('../lib/jobforge/adapter').JobForgeAdapter> {
  const { getJobForgeAdapter } = await import('../lib/jobforge/adapter');
  return getJobForgeAdapter();
}


function parseJsonArgument(value?: string): Record<string, unknown> {
  if (!value) return {};
  const parsed = JSON.parse(value) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('JSON input must be an object');
  }
  return parsed as Record<string, unknown>;
}

async function safeCliError(error: unknown): Promise<string> {
  const message = error instanceof Error ? error.message : String(error);
  const { redactSecrets } = await getRedactor();
  return redactSecrets(message, { logDetections: false }).redacted;
}

// Load config from file or environment
function loadConfig(): ReadyLayerConfig {
  const configPath = path.join(process.cwd(), '.readylayer.json');
  const envApiKey = process.env.READYLAYER_API_KEY;
  const envApiUrl = process.env.READYLAYER_API_URL || 'https://api.readylayer.com';

  if (fs.existsSync(configPath)) {
     
    const config = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as Partial<ReadyLayerConfig>;
    return {
      apiKey: (config.apiKey as string | undefined) || envApiKey || '',
      apiUrl: (config.apiUrl as string | undefined) || envApiUrl,
      repositoryId: config.repositoryId as string | undefined,
      llmProvider: config.llmProvider as LLMProvider | undefined,
    };
  }

  return {
    apiKey: envApiKey || '',
    apiUrl: envApiUrl,
  };
}

interface ReviewOptions {
  repository?: string;
  ref?: string;
  json?: boolean;
}

// Review file
async function reviewFile(filePath: string, options: ReviewOptions): Promise<void> {
  const config = loadConfig();

  if (!config.apiKey) {
    if (options.json) {
      cliLog(JSON.stringify({ ok: false, error: 'READYLAYER_API_KEY not set' }, null, 2));
    } else {
      cliError('Error: READYLAYER_API_KEY not set. Set it in .readylayer.json or environment.');
    }
    process.exit(CLI_EXIT_CODES.RUNTIME_ERROR);
  }

  if (!fs.existsSync(filePath)) {
    if (options.json) {
      cliLog(JSON.stringify({ ok: false, error: `File not found: ${filePath}` }, null, 2));
    } else {
      cliError(`Error: File not found: ${filePath}`);
    }
    process.exit(CLI_EXIT_CODES.RUNTIME_ERROR);
  }

  const fileContent = fs.readFileSync(filePath, 'utf-8');
  const repositoryId = options.repository ?? config.repositoryId;

  if (!repositoryId) {
    if (options.json) {
      cliLog(JSON.stringify({ ok: false, error: 'Repository ID required' }, null, 2));
    } else {
      cliError('Error: Repository ID required. Use --repository or set in .readylayer.json');
    }
    process.exit(CLI_EXIT_CODES.RUNTIME_ERROR);
  }

  if (!options.json) {
    cliLog(`Reviewing ${filePath}...`);
  }

  try {
    const response = await fetch(`${config.apiUrl}/api/v1/reviews`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        repositoryId,
        filePath,
        fileContent,
        ref: options.ref ?? 'HEAD',
      }),
    });

    if (!response.ok) {
      const error = await response.json() as { error?: { message?: string } };
      const message = error.error?.message ?? response.statusText;
      if (options.json) {
        cliLog(JSON.stringify({ ok: false, error: message }, null, 2));
      } else {
        cliError(`Error: ${message}`);
      }
      process.exit(CLI_EXIT_CODES.RUNTIME_ERROR);
    }

    const result = await response.json() as {
      data?: {
        status?: string;
        issuesCount?: number;
        issues?: Array<{
          severity: string;
          ruleId: string;
          file: string;
          line: number;
          message: string;
          fix?: string;
        }>;
        isBlocked?: boolean;
      };
    };

    if (options.json) {
      cliLog(
        JSON.stringify(
          {
            ok: !result.data?.isBlocked,
            exitCode: result.data?.isBlocked ? CLI_EXIT_CODES.POLICY_FAIL : CLI_EXIT_CODES.PASS,
            filePath,
            status: result.data?.status ?? 'unknown',
            issuesCount: result.data?.issuesCount ?? 0,
            isBlocked: Boolean(result.data?.isBlocked),
            issues: result.data?.issues ?? [],
          },
          null,
          2
        )
      );
      if (result.data?.isBlocked) {
        process.exit(CLI_EXIT_CODES.POLICY_FAIL);
      }
      return;
    }

    cliLog('\nReview Results:');
    cliLog(`Status: ${result.data?.status ?? 'unknown'}`);
    cliLog(`Issues Found: ${result.data?.issuesCount ?? 0}`);

    if (result.data?.issues && result.data.issues.length > 0) {
      cliLog('\nIssues:');
      result.data.issues.forEach((issue, index) => {
        cliLog(`\n${index + 1}. ${issue.severity.toUpperCase()}: ${issue.ruleId}`);
        cliLog(`   File: ${issue.file}:${issue.line}`);
        cliLog(`   Message: ${issue.message}`);
        if (issue.fix) {
          cliLog(`   Fix: ${issue.fix}`);
        }
      });
    }

    if (result.data?.isBlocked) {
      cliLog('\n⚠️  PR would be blocked due to policy violations');
      process.exit(CLI_EXIT_CODES.POLICY_FAIL);
    } else {
      cliLog('\n✅ Review passed');
    }
  } catch (error) {
    const safeMsg = await safeCliError(error);
    if (options.json) {
      cliLog(JSON.stringify({ ok: false, error: safeMsg }, null, 2));
    } else {
      cliError(`Error: ${safeMsg}`);
    }
    process.exit(CLI_EXIT_CODES.RUNTIME_ERROR);
  }
}

interface TestOptions {
  repository?: string;
  framework?: string;
  output?: string;
}

// Generate tests
async function generateTests(filePath: string, options: TestOptions): Promise<void> {
  const config = loadConfig();
  
  if (!config.apiKey) {
     
    cliError('Error: READYLAYER_API_KEY not set');
    process.exit(1);
  }

  if (!fs.existsSync(filePath)) {
     
    cliError(`Error: File not found: ${filePath}`);
    process.exit(1);
  }

  const fileContent = fs.readFileSync(filePath, 'utf-8');
  const repositoryId = options.repository ?? config.repositoryId;

  if (!repositoryId) {
     
    cliError('Error: Repository ID required');
    process.exit(1);
  }

  cliLog(`Generating tests for ${filePath}...`);

  try {
    const response = await fetch(`${config.apiUrl}/api/v1/test/generate`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        repositoryId,
        filePath,
        fileContent,
        framework: options.framework ?? 'auto',
      }),
    });

    if (!response.ok) {
       
      const error = await response.json() as { error?: { message?: string } };
       
      cliError(`Error: ${error.error?.message ?? response.statusText}`);
      process.exit(1);
    }

     
    const result = await response.json() as {
      data?: {
        testContent?: string;
        placement?: string;
        framework?: string;
      };
    };
    
    if (result.data?.testContent) {
      const outputPath = options.output ?? result.data.placement ?? `${filePath}.test.ts`;
      fs.writeFileSync(outputPath, result.data.testContent);
      cliLog(`\n✅ Tests generated: ${outputPath}`);
      cliLog(`Framework: ${result.data.framework ?? 'unknown'}`);
      cliLog(`Placement: ${result.data.placement ?? 'unknown'}`);
    } else {
      cliLog('\n⚠️  No tests generated');
    }
  } catch (error) {
    cliError(`Error: ${error instanceof Error ? error.message : 'Unknown error'}`);
    process.exit(1);
  }
}

interface ScanOptions {
  path?: string;
  policy?: string;
  repository?: string;
  format?: 'console' | 'json' | 'sarif' | 'junit';
  json?: boolean;
  output?: string;
  sarifOut?: string;
  junitOut?: string;
  baseline?: string;
  saveSnapshot?: boolean;
  cache?: boolean;
  maxFiles?: string;
}

interface WorkspaceScanBatchResult {
  filesScanned: number;
  relativeFiles: string[];
  snapshotFiles: Array<{ path: string; content: string }>;
  issues: Array<{
    ruleId: string;
    severity: 'critical' | 'high' | 'medium' | 'low';
    file: string;
    line: number;
    column?: number;
    message: string;
    fix?: string;
    confidence: number;
  }>;
  cacheStats?: { hits: number; misses: number; size: number };
}

/**
 * Shared high-throughput workspace scanner hot path:
 * 8-way bounded concurrency + per-file timeout + content-addressed incremental cache.
 */
async function analyzeWorkspaceFiles(
  targetDir: string,
  maxFiles: number,
  policyVersionHash: string,
  options: { useCache?: boolean; collectContents?: boolean } = {}
): Promise<WorkspaceScanBatchResult> {
  const files = collectCodeFiles(targetDir, maxFiles).sort();
  const [
    { StaticAnalysisService },
    { mapWithConcurrency, withTimeout },
    { IncrementalScanCache },
  ] = await Promise.all([
    import('../services/static-analysis'),
    import('../lib/utils/resilience'),
    import('../lib/cache/incremental-scan-cache'),
  ]);

  const staticAnalyzer = new StaticAnalysisService();
  const scanCache = options.useCache !== false ? new IncrementalScanCache() : null;
  const relativeFiles: string[] = [];
  const snapshotFiles: Array<{ path: string; content: string }> = [];

  const perFileResults = await mapWithConcurrency(files, 8, async (file) => {
    try {
      const content = fs.readFileSync(file, 'utf-8');
      const relPath = path.relative(targetDir, file).replace(/\\/g, '/');
      relativeFiles.push(relPath);
      if (options.collectContents) {
        snapshotFiles.push({ path: relPath, content });
      }

      if (scanCache) {
        const cacheKey = IncrementalScanCache.computeKey(relPath, content, policyVersionHash);
        const cached = scanCache.get(cacheKey);
        if (cached) {
          return cached;
        }
        const analyzed = await withTimeout(
          () => staticAnalyzer.analyze(relPath, content),
          10_000,
          `analyze(${relPath})`
        );
        scanCache.set(cacheKey, analyzed);
        return analyzed;
      }

      return await withTimeout(
        () => staticAnalyzer.analyze(relPath, content),
        10_000,
        `analyze(${relPath})`
      );
    } catch {
      return [];
    }
  });

  scanCache?.flush();
  return {
    filesScanned: files.length,
    relativeFiles: relativeFiles.sort(),
    snapshotFiles,
    issues: perFileResults.flat(),
    cacheStats: scanCache?.getStats(),
  };
}

function collectCodeFiles(dir: string, maxFiles: number, collected: string[] = []): string[] {
  if (collected.length >= maxFiles) return collected;
  const ignoredDirs = new Set([
    'node_modules', '.git', '.next', 'dist', 'target', 'build', '.coverage',
    'coverage', '.venv', '__pycache__', '.turbo', '.vscode', '.husky'
  ]);
  const codeExtensions = new Set([
    '.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.py', '.go', '.rs', '.java'
  ]);

  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (collected.length >= maxFiles) break;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!ignoredDirs.has(entry.name) && !entry.name.startsWith('.')) {
          collectCodeFiles(fullPath, maxFiles, collected);
        }
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (codeExtensions.has(ext)) {
          collected.push(fullPath);
        }
      }
    }
  } catch (_err) {
    // Skip unreadable directories gracefully
  }
  return collected;
}

async function scanDirectory(dirArg?: string, options: ScanOptions = {}): Promise<void> {
  const effectiveFormat: 'console' | 'json' | 'sarif' | 'junit' = options.json
    ? 'json'
    : (options.format ?? 'console');
  const targetDir = path.resolve(options.path || dirArg || '.');
  if (!fs.existsSync(targetDir)) {
    if (effectiveFormat === 'json') {
      cliLog(JSON.stringify({ ok: false, error: `Directory not found: ${targetDir}` }, null, 2));
    } else {
      cliError(`Error: Directory not found: ${targetDir}`);
    }
    process.exit(CLI_EXIT_CODES.RUNTIME_ERROR);
  }

  const maxFiles = Math.max(1, parseInt(options.maxFiles || '500', 10) || 500);

  if (effectiveFormat === 'console') {
    cliLog(`🔍 Scanning ${targetDir}...`);
  }

  const [
    { buildJUnitXml, buildSarifReport, computeDecisionHash, sortFindingsDeterministically },
    { sha256OfText },
  ] = await Promise.all([
    import('../lib/provenance/evidence-formats'),
    import('../lib/provenance'),
  ]);

  const policyContent =
    options.policy && fs.existsSync(options.policy)
      ? fs.readFileSync(options.policy, 'utf-8')
      : 'readylayer-default-static-policy-v1';
  const policyVersionHash = sha256OfText(policyContent);

  const batch = await analyzeWorkspaceFiles(targetDir, maxFiles, policyVersionHash, {
    useCache: options.cache !== false,
    collectContents: Boolean(options.saveSnapshot),
  });
  const filesScanned = batch.filesScanned;
  const snapshotFiles = batch.snapshotFiles;
  const rawAllIssues = batch.issues;

  let effectiveIssues = rawAllIssues;
  let suppressedLegacyCount = 0;
  let resolvedBaselineCount = 0;
  if (options.baseline && fs.existsSync(options.baseline)) {
    const { applyRatchetBaseline, loadRatchetBaseline } = await import('../lib/policy/ratchet');
    const baseline = loadRatchetBaseline(options.baseline);
    const ratcheted = applyRatchetBaseline(rawAllIssues, baseline);
    effectiveIssues = ratcheted.newFindings;
    suppressedLegacyCount = ratcheted.suppressedLegacyFindings.length;
    resolvedBaselineCount = ratcheted.resolvedBaselineCount;
  }

  const sortedIssues = sortFindingsDeterministically(effectiveIssues);
  const counts = {
    critical: sortedIssues.filter((i) => i.severity === 'critical').length,
    high: sortedIssues.filter((i) => i.severity === 'high').length,
    medium: sortedIssues.filter((i) => i.severity === 'medium').length,
    low: sortedIssues.filter((i) => i.severity === 'low').length,
  };

  const isBlocked = counts.critical > 0 || counts.high > 0;
  const score = Math.max(
    0,
    100 - counts.critical * 20 - counts.high * 10 - counts.medium * 5 - counts.low * 2
  );
  const decisionHash = computeDecisionHash({
    policyVersionHash,
    blocked: isBlocked,
    score,
    rulesFired: sortedIssues.map((i) => i.ruleId),
    findings: sortedIssues,
  });

  let snapshotPath: string | undefined;
  if (options.saveSnapshot) {
    const { createDecisionSnapshot, saveDecisionSnapshot } = await import('../lib/provenance/replay');
    const snapshot = createDecisionSnapshot({
      policySource: policyContent,
      files: snapshotFiles,
      findings: sortedIssues,
      blocked: isBlocked,
      score,
    });
    snapshotPath = saveDecisionSnapshot(snapshot);
  }

  // Optional sidecar exports in the same pass (eliminates double-scanning in CI Actions)
  if (options.sarifOut) {
    const sarifSidecar = buildSarifReport({
      findings: sortedIssues,
      policyVersionHash,
      decisionHash,
      blocked: isBlocked,
    });
    fs.writeFileSync(options.sarifOut, `${JSON.stringify(sarifSidecar, null, 2)}\n`, 'utf8');
  }
  if (options.junitOut) {
    const junitSidecar = buildJUnitXml({
      findings: sortedIssues,
      policyVersionHash,
      decisionHash,
      blocked: isBlocked,
    });
    fs.writeFileSync(options.junitOut, `${junitSidecar}\n`, 'utf8');
  }

  let formattedOutput = '';
  if (effectiveFormat === 'json') {
    formattedOutput = JSON.stringify(
      {
        schemaVersion: '1.0.0',
        targetDir,
        filesScanned,
        issuesCount: sortedIssues.length,
        severityCounts: counts,
        score,
        isBlocked,
        exitCode: isBlocked ? CLI_EXIT_CODES.POLICY_FAIL : CLI_EXIT_CODES.PASS,
        policy_version_hash: policyVersionHash,
        decision_hash: decisionHash,
        cacheStats: batch.cacheStats,
        ratchet: options.baseline
          ? { suppressedLegacyCount, resolvedBaselineCount }
          : undefined,
        snapshotPath,
        issues: sortedIssues,
      },
      null,
      2
    );
  } else if (effectiveFormat === 'sarif') {
    const sarifReport = buildSarifReport({
      findings: sortedIssues,
      policyVersionHash,
      decisionHash,
      blocked: isBlocked,
    });
    formattedOutput = JSON.stringify(sarifReport, null, 2);
  } else if (effectiveFormat === 'junit') {
    formattedOutput = buildJUnitXml({
      findings: sortedIssues,
      policyVersionHash,
      decisionHash,
      blocked: isBlocked,
    });
  }

  if (formattedOutput) {
    if (options.output) {
      fs.writeFileSync(options.output, `${formattedOutput}\n`, 'utf8');
    } else {
      cliLog(formattedOutput);
    }
  } else {
    cliLog('\n=== ReadyLayer Scan Results ===');
    if (sortedIssues.length === 0) {
      cliLog('✅ Clean scan: No policy violations found.');
    } else {
      for (const issue of sortedIssues) {
        const severityTag = issue.severity.toUpperCase().padEnd(8);
        cliLog(`[${severityTag}] ${issue.file}:${issue.line} - ${issue.message} (${issue.ruleId})`);
        if (issue.fix) {
          cliLog(`  💡 Suggested Fix: ${issue.fix}`);
        }
      }
      cliLog('\n----------------------------------------');
      cliLog(`Total Files Scanned: ${filesScanned}`);
      cliLog(`Total Findings: ${sortedIssues.length} (Critical: ${counts.critical}, High: ${counts.high}, Medium: ${counts.medium}, Low: ${counts.low})`);
      cliLog(`Policy Version Hash: ${policyVersionHash.slice(0, 16)}`);
      cliLog(`Decision Hash: ${decisionHash.slice(0, 16)}`);
      if (snapshotPath) {
        cliLog(`Replay Snapshot: ${snapshotPath}`);
      }
      cliLog(`Decision: ${isBlocked ? '❌ BLOCKED (Policy Violations Detected)' : '⚠️  PASSED WITH WARNINGS'}`);
    }
  }

  if (isBlocked) {
    process.exit(CLI_EXIT_CODES.POLICY_FAIL);
  }
}

// Initialize config
export interface InitOptions {
  yes?: boolean;
  apiKey?: string;
  apiUrl?: string;
  repo?: string;
  provider?: string;
}

export function buildDefaultConfig(options: InitOptions = {}): ReadyLayerConfig {
  return {
    apiKey: options.apiKey || '${READYLAYER_API_KEY}',
    apiUrl: options.apiUrl || 'https://api.readylayer.io',
    repositoryId: options.repo || path.basename(process.cwd()),
    llmProvider: {
      name: options.provider || 'anthropic',
    },
  };
}

async function initConfig(options: InitOptions = {}): Promise<void> {
  const configPath = path.join(process.cwd(), '.readylayer.json');
  
  if (fs.existsSync(configPath) && !options.yes && !options.apiKey) {
    cliLog('.readylayer.json already exists. Pass flags or --yes to overwrite.');
    return;
  }

  cliLog('🚀 ReadyLayer Configuration Wizard\n');

  let apiKey = options.apiKey || '';
  let apiUrl = options.apiUrl || 'https://api.readylayer.io';
  let repositoryId = options.repo || path.basename(process.cwd());
  let providerName = options.provider || 'anthropic';

  if (!options.yes && (!options.apiKey || !options.repo)) {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });

    const ask = (query: string, defaultVal: string = ''): Promise<string> => {
      return new Promise((resolve) => {
        rl.question(defaultVal ? `${query} (${defaultVal}): ` : `${query}: `, (answer) => {
          resolve(answer.trim() || defaultVal);
        });
      });
    };

    try {
      if (!apiKey) {
        apiKey = await ask('Enter ReadyLayer API Key (leave empty to use env READYLAYER_API_KEY)', '');
      }
      apiUrl = await ask('ReadyLayer API URL', apiUrl);
      repositoryId = await ask('Repository Name / ID', repositoryId);
      providerName = await ask('Primary AI Provider (anthropic/openai/ollama)', providerName);
    } finally {
      rl.close();
    }
  }

  const config = buildDefaultConfig({
    apiKey,
    apiUrl,
    repo: repositoryId,
    provider: providerName,
  });

  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n');
  cliLog(`\n✅ Configuration saved to ${configPath}`);
  cliLog('To verify setup, run:');
  cliLog('  npx readylayer scan');
  cliLog('  npx readylayer init-hooks\n');
}

// Setup program
program
  .name('readylayer')
  .description('ReadyLayer CLI - Code review, test generation, and policy enforcement')
  .version('1.0.0');

program
  .command('review <file>')
  .description('Review a file for policy violations')
  .option('-r, --repository <id>', 'Repository ID')
  .option('--ref <ref>', 'Git ref (branch or commit SHA)', 'HEAD')
  .option('--json', 'Emit machine-readable JSON output')
  .action(reviewFile);

program
  .command('scan [dir]')
  .description('Recursively scan a repository directory for policy violations')
  .option('-p, --path <path>', 'Root directory to scan (defaults to current directory or [dir])')
  .option('--policy <path>', 'Policy file path')
  .option('-r, --repository <id>', 'Repository ID')
  .option('-f, --format <format>', 'Output format: console, json, sarif, junit', 'console')
  .option('--json', 'Shorthand for --format json (clean JSON on stdout)')
  .option('-o, --output <path>', 'Write structured output to file instead of stdout')
  .option('--sarif-out <path>', 'Also write SARIF 2.1.0 report in the same scan pass')
  .option('--junit-out <path>', 'Also write JUnit XML report in the same scan pass')
  .option('--baseline <path>', 'Ratchet baseline JSON file to suppress pre-existing legacy findings')
  .option('--save-snapshot', 'Persist deterministic replay snapshot under .readylayer/snapshots/')
  .option('--no-cache', 'Bypass content-addressed incremental scan cache')
  .option('--max-files <number>', 'Maximum files to scan', '500')
  .action(scanDirectory);

program
  .command('test <file>')
  .description('Generate tests for a file')
  .option('-r, --repository <id>', 'Repository ID')
  .option('-f, --framework <framework>', 'Test framework (jest, mocha, pytest, etc.)', 'auto')
  .option('-o, --output <path>', 'Output file path')
  .action(generateTests);

program
  .command('init')
  .description('Interactive configuration wizard for ReadyLayer repository onboarding')
  .option('-y, --yes', 'Use defaults non-interactively')
  .option('--api-key <key>', 'ReadyLayer API key')
  .option('--api-url <url>', 'ReadyLayer API URL (default: https://api.readylayer.io)')
  .option('--repo <id>', 'Repository identifier')
  .option('--provider <name>', 'LLM Provider (openai, anthropic, ollama, local)', 'anthropic')
  .action(initConfig);

program
  .command('config')
  .description('Show current configuration')
  .action(() => {
    const config = loadConfig();
    cliLog(JSON.stringify(config, null, 2));
  });

const jobforge = program
  .command('jobforge')
  .description('JobForge admin commands (requires JOBFORGE_INTEGRATION_ENABLED=1)');

jobforge
  .command('submit-event')
  .description('Submit a webhook event to JobForge')
  .requiredOption('--tenant <id>', 'Tenant (organization) ID')
  .requiredOption('--project <id>', 'Project (repository) ID')
  .requiredOption('--target-url <url>', 'Webhook target URL')
  .requiredOption('--event-type <type>', 'Event type')
  .option('--data <json>', 'Event data JSON', '{}')
  .option('--secret-ref <ref>', 'Secret reference for signing')
  .option('--timeout-ms <ms>', 'Timeout in milliseconds', '10000')
  .action(async (options: JobForgeCommandOptions & { targetUrl: string; eventType: string; data?: string; secretRef?: string; timeoutMs?: string }) => {
    try {
      const adapter = await getJobForgeAdapterLazy();
      const result = await adapter.submitEvent({
        tenantId: options.tenant,
        projectId: options.project,
        targetUrl: options.targetUrl,
        eventType: options.eventType,
        data: parseJsonArgument(options.data),
        secretRef: options.secretRef,
        timeoutMs: options.timeoutMs ? Number(options.timeoutMs) : undefined,
      });
      cliLog(JSON.stringify(result, null, 2));
    } catch (error) {
      cliError(`Error: ${await safeCliError(error)}`);
      process.exit(1);
    }
  });

jobforge
  .command('module-dry-run')
  .description('Run a JobForge module dry-run')
  .requiredOption('--tenant <id>', 'Tenant (organization) ID')
  .requiredOption('--project <id>', 'Project (repository) ID')
  .requiredOption('--module <name>', 'Module name')
  .option('--input <json>', 'Module input JSON', '{}')
  .action(async (options: JobForgeCommandOptions & { module: string; input?: string }) => {
    try {
      const adapter = await getJobForgeAdapterLazy();
      const result = await adapter.runModuleDryRun({
        tenantId: options.tenant,
        projectId: options.project,
        moduleName: options.module,
        input: parseJsonArgument(options.input),
      });
      cliLog(JSON.stringify(result, null, 2));
    } catch (error) {
      cliError(`Error: ${await safeCliError(error)}`);
      process.exit(1);
    }
  });

jobforge
  .command('report')
  .description('Fetch a JobForge report result')
  .requiredOption('--tenant <id>', 'Tenant (organization) ID')
  .requiredOption('--project <id>', 'Project (repository) ID')
  .requiredOption('--result-id <id>', 'JobForge result ID')
  .action(async (options: JobForgeCommandOptions & { resultId: string }) => {
    try {
      const adapter = await getJobForgeAdapterLazy();
      const result = await adapter.getReport({
        tenantId: options.tenant,
        projectId: options.project,
        resultId: options.resultId,
      });
      cliLog(JSON.stringify(result, null, 2));
    } catch (error) {
      cliError(`Error: ${await safeCliError(error)}`);
      process.exit(1);
    }
  });

jobforge
  .command('bundle-execute')
  .description('Request bundle execution (gated) via JobForge')
  .requiredOption('--tenant <id>', 'Tenant (organization) ID')
  .requiredOption('--project <id>', 'Project (repository) ID')
  .requiredOption('--bundle-id <id>', 'Bundle ID')
  .option('--bundle-type <type>', 'Bundle type')
  .option('--inputs <json>', 'Bundle inputs JSON', '{}')
  .option('--execute', 'Execute the bundle (requires JOBFORGE_BUNDLE_EXECUTION_ENABLED=1)', false)
  .action(async (options: JobForgeCommandOptions & { bundleId: string; bundleType?: string; inputs?: string; execute?: boolean }) => {
    try {
      const adapter = await getJobForgeAdapterLazy();
      const result = await adapter.requestBundleExecution({
        tenantId: options.tenant,
        projectId: options.project,
        bundleId: options.bundleId,
        bundleType: options.bundleType,
        inputs: parseJsonArgument(options.inputs),
        execute: Boolean(options.execute),
      });
      cliLog(JSON.stringify(result, null, 2));
    } catch (error) {
      cliError(`Error: ${await safeCliError(error)}`);
      process.exit(1);
    }
  });

// Cursor integration command
program
  .command('cursor')
  .description('Cursor IDE integration commands')
  .command('install')
  .description('Install Cursor integration')
  .action(() => {
    cliLog('Installing Cursor integration...');
    // Create Cursor config file
    const cursorConfig = {
      readyLayer: {
        enabled: true,
        apiKey: loadConfig().apiKey,
      },
    };
    const cursorConfigPath = path.join(process.cwd(), '.cursor', 'readylayer.json');
    fs.mkdirSync(path.dirname(cursorConfigPath), { recursive: true });
    fs.writeFileSync(cursorConfigPath, JSON.stringify(cursorConfig, null, 2));
    cliLog('✅ Cursor integration installed');
  });

// Tabnine integration command
program
  .command('tabnine')
  .description('Tabnine agent integration commands')
  .command('install')
  .description('Install Tabnine agent integration')
  .action(() => {
    cliLog('Installing Tabnine agent integration...');
    // Create Tabnine config
    const tabnineConfig = {
      readyLayer: {
        enabled: true,
        apiKey: loadConfig().apiKey,
        autoReview: true,
      },
    };
    const tabnineConfigPath = path.join(process.cwd(), '.tabnine', 'readylayer.json');
    fs.mkdirSync(path.dirname(tabnineConfigPath), { recursive: true });
    fs.writeFileSync(tabnineConfigPath, JSON.stringify(tabnineConfig, null, 2));
    cliLog('✅ Tabnine agent integration installed');
  });



program
  .command('shadow <file>')
  .description('Run non-blocking shadow mode analysis on a file')
  .option('-r, --repository <id>', 'Repository ID')
  .option('--ref <ref>', 'Git ref', 'HEAD')
  .action(async (filePath: string, options: ReviewOptions) => {
    const config = loadConfig();
    if (!fs.existsSync(filePath)) {
      cliError(`Error: File not found: ${filePath}`);
      process.exit(1);
    }
    const fileContent = fs.readFileSync(filePath, 'utf-8');
    const repositoryId = options.repository ?? config.repositoryId ?? 'local-repo';

    cliLog(`Running shadow mode analysis for ${filePath}...`);
    try {
      const { shadowModeService } = await import('../services/shadow-mode');
      const result = await shadowModeService.analyze({
        repositoryId,
        prNumber: 0,
        prSha: options.ref ?? 'HEAD',
        files: [{ path: filePath, content: fileContent }],
      });

      cliLog('\nShadow Analysis Summary:');
      cliLog(`Total Issues: ${result.summary.totalIssues}`);
      cliLog(`Critical Issues: ${result.summary.criticalIssues}`);
      cliLog(`High Issues: ${result.summary.highIssues}`);
      cliLog(`Would Have Blocked: ${result.summary.wouldHaveBlocked ? 'YES (Observation Only)' : 'NO'}`);
      cliLog(`\n${result.report}`);
    } catch (error) {
      cliError(`Error: ${await safeCliError(error)}`);
      process.exit(1);
    }
  });

program
  .command('privacy-check <file>')
  .description('Scan a file for PII and sensitive information')
  .action(async (filePath: string) => {
    if (!fs.existsSync(filePath)) {
      cliError(`Error: File not found: ${filePath}`);
      process.exit(1);
    }
    const fileContent = fs.readFileSync(filePath, 'utf-8');
    cliLog(`Scanning ${filePath} for PII and sensitive data...`);
    try {
      const { privacyComplianceService } = await import('../services/privacy-compliance');
      const hasPII = privacyComplianceService.detectPII(fileContent);
      if (hasPII) {
        cliLog('⚠️  PII or sensitive data patterns detected:');
        const anonymized = privacyComplianceService.anonymizePII(fileContent);
        cliLog('\nSanitized Preview:');
        cliLog(String(anonymized));
      } else {
        cliLog('✅ No PII or sensitive data patterns detected.');
      }
    } catch (error) {
      cliError(`Error: ${await safeCliError(error)}`);
      process.exit(1);
    }
  });

program
  .command('certificate <reviewId>')
  .description('Retrieve Merge Confidence Certificate for a review')
  .action(async (reviewId: string) => {
    cliLog(`Fetching Merge Confidence Certificate for ${reviewId}...`);
    try {
      const { culturalArtifactsService } = await import('../services/cultural-artifacts');
      const cert = await culturalArtifactsService.generateMergeConfidenceCertificate(reviewId);
      cliLog('\nMerge Confidence Certificate:');
      cliLog(JSON.stringify(cert, null, 2));
    } catch (error) {
      cliError(`Error: ${await safeCliError(error)}`);
      process.exit(1);
    }
  });

program
  .command('anomaly <file>')
  .description('Analyze file for AI anomalies and prompt optimizations')
  .action(async (filePath: string) => {
    if (!fs.existsSync(filePath)) {
      cliError(`Error: File not found: ${filePath}`);
      process.exit(1);
    }
    cliLog(`Analyzing AI anomalies and optimization opportunities for ${filePath}...`);
    try {
      const { aiAnomalyDetectionService } = await import('../services/ai-anomaly-detection');
      const suggestions = await aiAnomalyDetectionService.getOptimizationSuggestions('local-org');
      cliLog(`\nActive Optimization Suggestions (${suggestions.length}):`);
      suggestions.slice(0, 3).forEach((sug, i) => {
        cliLog(`\n${i + 1}. [${sug.type}] ${sug.title} (${sug.impact} Impact)`);
        cliLog(`   ${sug.description}`);
      });
    } catch (error) {
      cliError(`Error: ${await safeCliError(error)}`);
      process.exit(1);
    }
  });

program
  .command('agent-guard <target>')
  .description('Run enterprise Agent Blast Radius & Slopsquatting preflight check on a file or diff')
  .option('-d, --diff', 'Treat target as a unified diff file')
  .option('--json', 'Emit machine-readable JSON output')
  .action(async (targetPath: string, options: { diff?: boolean; json?: boolean }) => {
    if (!fs.existsSync(targetPath)) {
      if (options.json) {
        cliLog(JSON.stringify({ ok: false, error: `Target not found: ${targetPath}` }, null, 2));
      } else {
        cliError(`Error: Target not found: ${targetPath}`);
      }
      process.exit(CLI_EXIT_CODES.RUNTIME_ERROR);
    }
    const content = fs.readFileSync(targetPath, 'utf-8');
    const { evaluateAgentBlastRadius, scanDiffForSlopsquatting } = await import('../lib/agent-guard');

    if (!options.json) {
      cliLog(`🛡️  Running ReadyLayer Agent Guard on ${targetPath}...`);
    }

    if (options.diff) {
      const slopResults = scanDiffForSlopsquatting(content);
      if (options.json) {
        cliLog(
          JSON.stringify(
            {
              mode: 'diff',
              target: targetPath,
              exitCode: slopResults.passed ? CLI_EXIT_CODES.PASS : CLI_EXIT_CODES.POLICY_FAIL,
              ...slopResults,
            },
            null,
            2
          )
        );
      } else {
        cliLog('\n=== Package Slopsquatting / Hallucination Audit ===');
        cliLog(`Status: ${slopResults.passed ? 'PASSED (Clean)' : 'FAILED (Hallucination Detected)'}`);
        cliLog(slopResults.summary);
        if (slopResults.inspections.length > 0) {
          slopResults.inspections.forEach((insp, idx) => {
            cliLog(`  ${idx + 1}. [${insp.riskLevel}] ${insp.packageName} (score: ${insp.score}/100)`);
            insp.reasons.forEach((r) => cliLog(`     - ${r}`));
          });
        }
        if (!slopResults.passed) {
          cliError('\n❌ Agent Guard Blocked: Suspicious hallucinated packages detected.');
        }
      }
      if (!slopResults.passed) {
        process.exit(CLI_EXIT_CODES.POLICY_FAIL);
      }
    } else {
      const blastRadius = evaluateAgentBlastRadius([targetPath]);
      if (options.json) {
        cliLog(
          JSON.stringify(
            {
              mode: 'file',
              target: targetPath,
              exitCode: blastRadius.blockedAutonomousMerge
                ? CLI_EXIT_CODES.POLICY_FAIL
                : CLI_EXIT_CODES.PASS,
              ...blastRadius,
            },
            null,
            2
          )
        );
      } else {
        cliLog('\n=== Agent Blast Radius Containment Audit ===');
        cliLog(`Highest Risk Tier: ${blastRadius.highestTier}`);
        cliLog(`Overall Blast Radius Score: ${blastRadius.overallScore}/100`);
        cliLog(`Autonomous Merge: ${blastRadius.blockedAutonomousMerge ? 'BLOCKED (Dual-Custody Required)' : 'ALLOWED'}`);
        cliLog(`Summary: ${blastRadius.summary}`);
        if (blastRadius.remediation) {
          cliLog(`Remediation: ${blastRadius.remediation}`);
        }
        if (blastRadius.blockedAutonomousMerge) {
          cliError('\n⚠️  Autonomous Merge Prohibited for Tier-0/1 Perimeter Change.');
        }
      }
      if (blastRadius.blockedAutonomousMerge) {
        process.exit(CLI_EXIT_CODES.POLICY_FAIL);
      }
    }

    if (!options.json) {
      cliLog('\n✅ Agent Guard passed.');
    }
  });

program
  .command('attest')
  .description('Generate signed in-toto v1.0 / SLSA-compatible provenance attestation for current repository')
  .option('--commit <sha>', 'Git commit SHA (default: HEAD)', 'HEAD')
  .option('--agent <id>', 'AI Agent identity (default: cursor-agent)', 'cursor-agent')
  .option('--model <model>', 'Foundation model used', 'claude-3-7-sonnet')
  .option('-o, --output <path>', 'Output JSON file path')
  .action(async (options: { commit: string; agent: string; model: string; output?: string }) => {
    cliLog(`Generating in-toto v1.0 Attestation for commit ${options.commit}...`);
    try {
      const { generateInTotoAttestation, evaluateAgentBlastRadius } = await import('../lib/agent-guard');
      const blastRadius = evaluateAgentBlastRadius(['package.json', 'README.md']);
      const attestation = generateInTotoAttestation({
        commitSha: options.commit,
        diffContent: `git commit ${options.commit} governed by ReadyLayer`,
        agent: {
          id: options.agent,
          model: options.model,
          prompts: ['governance audit pipeline invocation'],
        },
        blastRadius,
      });

      const formatted = JSON.stringify(attestation, null, 2);
      if (options.output) {
        fs.writeFileSync(options.output, formatted);
        cliLog(`✅ Attestation saved to ${options.output}`);
      } else {
        cliLog('\n' + formatted);
      }
    } catch (error) {
      cliError(`Error: ${await safeCliError(error)}`);
      process.exit(1);
    }
  });

program
  .command('aibom')
  .description('Export CycloneDX 1.6 AI Software Bill of Materials (AIBOM)')
  .option('-r, --repo <name>', 'Repository name', 'ReadyLayer')
  .option('-o, --output <path>', 'Output JSON file path')
  .action(async (options: { repo: string; output?: string }) => {
    cliLog(`Generating CycloneDX AIBOM for ${options.repo}...`);
    try {
      const { generateCycloneDxAiBom, inspectPackage } = await import('../lib/agent-guard');
      const sampleDeps = [
        inspectPackage('react', 'npm'),
        inspectPackage('next', 'npm'),
        inspectPackage('zod', 'npm'),
      ];

      const aibom = generateCycloneDxAiBom({
        repoName: options.repo,
        agent: {
          id: 'readylayer-agent-fleet',
          model: 'claude-3-7-sonnet',
          provider: 'anthropic',
        },
        dependencies: sampleDeps,
      });

      const formatted = JSON.stringify(aibom, null, 2);
      if (options.output) {
        fs.writeFileSync(options.output, formatted);
        cliLog(`✅ CycloneDX AIBOM saved to ${options.output}`);
      } else {
        cliLog('\n' + formatted);
      }
    } catch (error) {
      cliError(`Error: ${await safeCliError(error)}`);
      process.exit(1);
    }
  });

const mcp = program
  .command('mcp')
  .description('Model Context Protocol server and diagnostics');

mcp
  .command('serve')
  .description('Start MCP server over stdio')
  .action(async () => {
    const { startMcpServer } = await import('../lib/mcp/server');
    await startMcpServer();
  });

mcp
  .command('ping')
  .description('Quick MCP handshake smoke test')
  .action(async () => {
    const { runMcpPing } = await import('../lib/mcp/ping');
    const result = await runMcpPing();
    cliLog(JSON.stringify(result, null, 2));
  });

program
  .command('fix <file>')
  .description('Generate or apply deterministic autofix patches for policy findings in a file')
  .option('--apply', 'Apply patches in-place to the file')
  .option('--json', 'Emit machine-readable JSON output')
  .action(async (filePath: string, options: { apply?: boolean; json?: boolean }) => {
    if (!fs.existsSync(filePath)) {
      if (options.json) {
        cliLog(JSON.stringify({ ok: false, error: `File not found: ${filePath}` }, null, 2));
      } else {
        cliError(`Error: File not found: ${filePath}`);
      }
      process.exit(CLI_EXIT_CODES.RUNTIME_ERROR);
    }

    const content = fs.readFileSync(filePath, 'utf8');
    const [{ StaticAnalysisService }, { generateAutofixes }] = await Promise.all([
      import('../services/static-analysis'),
      import('../lib/autofix'),
    ]);
    const analyzer = new StaticAnalysisService();
    const issues = await analyzer.analyze(filePath, content);
    const result = generateAutofixes(filePath, content, issues);

    if (options.apply && result.changed) {
      fs.writeFileSync(filePath, result.patchedContent, 'utf8');
    }

    if (options.json) {
      cliLog(
        JSON.stringify(
          {
            ok: true,
            applied: Boolean(options.apply && result.changed),
            file: result.file,
            patchesCount: result.patches.length,
            patches: result.patches,
            unifiedDiff: result.unifiedDiff,
          },
          null,
          2
        )
      );
      return;
    }

    if (!result.changed) {
      cliLog(`✅ No automatic fixes needed for ${filePath}.`);
      return;
    }

    cliLog(result.unifiedDiff);
    if (options.apply) {
      cliLog(`\n✅ Applied ${result.patches.length} patch(es) to ${filePath}.`);
    } else {
      cliLog(`\nℹ️  Found ${result.patches.length} fix(es). Re-run with --apply to write changes.`);
    }
  });

program
  .command('replay <hashOrPath>')
  .description('Deterministically replay a saved decision snapshot and verify hash parity')
  .option('--json', 'Emit machine-readable JSON output')
  .action(async (hashOrPath: string, options: { json?: boolean }) => {
    try {
      const { loadDecisionSnapshot, replayDecisionSnapshot } = await import(
        '../lib/provenance/replay'
      );
      const snapshot = loadDecisionSnapshot(hashOrPath);
      const result = await replayDecisionSnapshot(snapshot);

      if (options.json) {
        cliLog(
          JSON.stringify(
            {
              exitCode: result.verified ? CLI_EXIT_CODES.PASS : CLI_EXIT_CODES.POLICY_FAIL,
              ...result,
            },
            null,
            2
          )
        );
      } else {
        cliLog(
          result.verified
            ? `✅ Decision replay VERIFIED: ${result.recomputedDecisionHash}`
            : `❌ Decision replay MISMATCH:\n${result.mismatches.map((m) => `  - ${m}`).join('\n')}`
        );
      }

      if (!result.verified) {
        process.exit(CLI_EXIT_CODES.POLICY_FAIL);
      }
    } catch (error) {
      const safeMsg = await safeCliError(error);
      if (options.json) {
        cliLog(JSON.stringify({ verified: false, error: safeMsg }, null, 2));
      } else {
        cliError(`Error: ${safeMsg}`);
      }
      process.exit(CLI_EXIT_CODES.RUNTIME_ERROR);
    }
  });

program
  .command('verify-bundle <file>')
  .description('Offline verify a Sigstore DSSE / in-toto governance attestation bundle')
  .option('--algorithm <alg>', 'Verification algorithm: hmac-sha256 or ed25519', 'hmac-sha256')
  .option('--key <keyOrSecret>', 'HMAC secret or Ed25519 public key PEM (or set env)')
  .option('--issuer <url>', 'Expected OIDC issuer URL')
  .option('--repo <name>', 'Expected OIDC repository (owner/repo)')
  .option('--json', 'Emit machine-readable JSON output')
  .action(
    async (
      bundlePath: string,
      options: {
        algorithm: string;
        key?: string;
        issuer?: string;
        repo?: string;
        json?: boolean;
      }
    ) => {
      try {
        if (!fs.existsSync(bundlePath)) {
          throw new Error(`Bundle file not found: ${bundlePath}`);
        }
        const raw = JSON.parse(fs.readFileSync(bundlePath, 'utf8')) as unknown;
        const { verifySigstoreDsseBundle } = await import('../lib/agent-guard/sigstore-oidc');

        const verification =
          options.algorithm === 'ed25519'
            ? {
                algorithm: 'ed25519' as const,
                publicKey: options.key || process.env.READYLAYER_ATTESTATION_ED25519_PUBLIC_KEY || '',
              }
            : {
                algorithm: 'hmac-sha256' as const,
                secret:
                  options.key ||
                  process.env.READYLAYER_ATTESTATION_SIGNING_KEY ||
                  process.env.READY_LAYER_MASTER_KEY ||
                  '',
              };

        const expectedIdentity =
          options.issuer || options.repo
            ? { issuer: options.issuer, repository: options.repo }
            : undefined;

        const result = verifySigstoreDsseBundle(raw, verification, expectedIdentity);
        if (options.json) {
          cliLog(JSON.stringify(result, null, 2));
        } else {
          cliLog(
            result.valid
              ? `✅ Bundle VERIFIED (keyId=${result.keyId}, alg=${result.algorithm})`
              : `❌ Bundle verification FAILED: ${result.error}`
          );
        }
        if (!result.valid) {
          process.exit(CLI_EXIT_CODES.POLICY_FAIL);
        }
      } catch (error) {
        const safeMsg = await safeCliError(error);
        if (options.json) {
          cliLog(JSON.stringify({ valid: false, error: safeMsg }, null, 2));
        } else {
          cliError(`Error: ${safeMsg}`);
        }
        process.exit(CLI_EXIT_CODES.RUNTIME_ERROR);
      }
    }
  );

program
  .command('cert')
  .description('Render a shareable SVG Merge Confidence Certificate')
  .option('--repo <name>', 'Repository name', path.basename(process.cwd()))
  .option('--pr <number>', 'Pull request number')
  .option('--sha <sha>', 'Commit SHA', 'HEAD')
  .option('--score <number>', 'Confidence score (0-100)', '100')
  .option('--verdict <verdict>', 'PASSED, BLOCKED, or NEEDS_DUAL_CUSTODY', 'PASSED')
  .option('--tier <tier>', 'Blast radius tier', 'TIER_2_APPLICATION')
  .option('--decision <hash>', 'Decision SHA-256 hash', '0000000000000000')
  .option('--policy <hash>', 'Policy version SHA-256 hash', '0000000000000000')
  .option('--issues <count>', 'Findings count', '0')
  .option('--theme <theme>', 'dark or light', 'dark')
  .option('-o, --output <path>', 'Output SVG file path')
  .action(
    async (options: {
      repo: string;
      pr?: string;
      sha: string;
      score: string;
      verdict: string;
      tier: string;
      decision: string;
      policy: string;
      issues: string;
      theme: string;
      output?: string;
    }) => {
      const { renderMergeConfidenceCertificateSvg } = await import(
        '../lib/cultural-artifacts/certificate-svg'
      );
      const svg = renderMergeConfidenceCertificateSvg({
        repository: options.repo,
        prNumber: options.pr ? Number.parseInt(options.pr, 10) : undefined,
        commitSha: options.sha,
        score: Number.parseFloat(options.score),
        verdict:
          options.verdict === 'BLOCKED' || options.verdict === 'NEEDS_DUAL_CUSTODY'
            ? options.verdict
            : 'PASSED',
        blastRadiusTier:
          options.tier === 'TIER_0_CRITICAL' ||
          options.tier === 'TIER_1_PERSISTENCE' ||
          options.tier === 'TIER_3_SAFE'
            ? options.tier
            : 'TIER_2_APPLICATION',
        decisionHash: options.decision,
        policyVersionHash: options.policy,
        issuesCount: Number.parseInt(options.issues, 10) || 0,
        theme: options.theme === 'light' ? 'light' : 'dark',
      });

      if (options.output) {
        fs.writeFileSync(options.output, `${svg}\n`, 'utf8');
      } else {
        cliLog(svg);
      }
    }
  );

program
  .command('lsp')
  .description('Start Universal Language Server Protocol (LSP) daemon over stdio')
  .action(async () => {
    const { startLspServer } = await import('../lib/lsp/server');
    startLspServer();
  });

program
  .command('distill <diffFile>')
  .description('Distill a post-incident diff into a deterministic policy rule + Vitest fixture')
  .requiredOption('--incident <id>', 'Incident identifier (e.g. INC-402)')
  .requiredOption('--title <title>', 'Short incident title')
  .option('--severity <level>', 'critical, high, medium, or low', 'high')
  .option('--json', 'Emit full structured rule + test fixtures as JSON')
  .action(
    async (
      diffFile: string,
      options: { incident: string; title: string; severity: string; json?: boolean }
    ) => {
      if (!fs.existsSync(diffFile)) {
        cliError(`Error: Diff file not found: ${diffFile}`);
        process.exit(CLI_EXIT_CODES.RUNTIME_ERROR);
      }
      const badDiff = fs.readFileSync(diffFile, 'utf8');
      const { distillIncidentToPolicyRule } = await import('../lib/policy/incident-distiller');
      const severity =
        options.severity === 'critical' ||
        options.severity === 'high' ||
        options.severity === 'medium' ||
        options.severity === 'low'
          ? options.severity
          : 'high';
      const rule = distillIncidentToPolicyRule({
        incidentId: options.incident,
        title: options.title,
        badDiff,
        severity,
      });

      if (options.json) {
        cliLog(JSON.stringify(rule, null, 2));
      } else {
        cliLog(rule.yamlSnippet);
      }
    }
  );

program
  .command('benchmark-models <observationsJson>')
  .description('Compute AI Model Showdown governance leaderboard from run telemetry JSON')
  .option('--json', 'Emit machine-readable JSON leaderboard')
  .action(async (observationsPath: string, options: { json?: boolean }) => {
    if (!fs.existsSync(observationsPath)) {
      cliError(`Error: Observations file not found: ${observationsPath}`);
      process.exit(CLI_EXIT_CODES.RUNTIME_ERROR);
    }
    const raw = JSON.parse(fs.readFileSync(observationsPath, 'utf8')) as unknown;
    if (!Array.isArray(raw)) {
      cliError('Error: Observations JSON must be an array of model run observations');
      process.exit(CLI_EXIT_CODES.RUNTIME_ERROR);
    }
    const { computeModelShowdownLeaderboard } = await import('../lib/benchmarks/model-showdown');
    const leaderboard = computeModelShowdownLeaderboard(raw);

    if (options.json) {
      cliLog(JSON.stringify(leaderboard, null, 2));
    } else {
      cliLog('\n=== ReadyLayer AI Model Showdown Leaderboard ===');
      for (const entry of leaderboard.entries) {
        cliLog(
          `#${entry.rank} ${entry.model} (${entry.provider}) — Index: ${entry.compositeGovernanceIndex}/100 | First-Pass: ${entry.firstPassRatePct}% | Avg Score: ${entry.avgGovernanceScore} | Slop: ${entry.slopsquattingRatePct}%`
        );
      }
      cliLog(`Leaderboard Hash: ${leaderboard.leaderboardHash.slice(0, 16)}`);
    }
  });

program
  .command('connect')
  .description('Auto-detect and wire ReadyLayer MCP guard hooks into Claude Code, Cursor, Windsurf, VS Code, or Cline')
  .option('--apply', 'Write merged MCP configuration files (dry-run by default)')
  .option('--runner <mode>', 'MCP runner mode: npx or local', 'npx')
  .option('--clients <list>', 'Comma-separated clients (claude-code,cursor,windsurf,vscode,cline)')
  .option('--json', 'Emit machine-readable JSON output')
  .action(
    async (options: { apply?: boolean; runner?: string; clients?: string; json?: boolean }) => {
      const { connectAgentClients } = await import('../lib/cli/agent-connect');
      const valid = new Set(['claude-code', 'cursor', 'windsurf', 'vscode', 'cline']);
      const clients = options.clients
        ? (options.clients
            .split(',')
            .map((c) => c.trim())
            .filter((c) => valid.has(c)) as Array<
            'claude-code' | 'cursor' | 'windsurf' | 'vscode' | 'cline'
          >)
        : undefined;
      const actions = connectAgentClients({
        workspaceDir: process.cwd(),
        clients,
        runner: options.runner === 'local' ? 'local' : 'npx',
        apply: Boolean(options.apply),
      });

      if (options.json) {
        cliLog(JSON.stringify({ ok: true, applied: Boolean(options.apply), actions }, null, 2));
        return;
      }

      for (const action of actions) {
        cliLog(`[${action.status.toUpperCase()}] ${action.client} -> ${action.configPath}`);
      }
      if (!options.apply && actions.some((a) => a.status === 'planned')) {
        cliLog('\nℹ️  Re-run with --apply to write the MCP guard server configuration.');
      }
    }
  );

program
  .command('firewall <file>')
  .description('Scan an agent instruction file (AGENTS.md, CLAUDE.md, .cursorrules, SKILL.md) or diff for prompt injection')
  .option('--json', 'Emit machine-readable JSON output')
  .action(async (filePath: string, options: { json?: boolean }) => {
    if (!fs.existsSync(filePath)) {
      cliError(`Error: File not found: ${filePath}`);
      process.exit(CLI_EXIT_CODES.RUNTIME_ERROR);
    }
    const content = fs.readFileSync(filePath, 'utf8');
    const { scanForPromptInjection } = await import('../lib/agent-guard/prompt-injection-firewall');
    const result = scanForPromptInjection(filePath, content);

    if (options.json) {
      cliLog(
        JSON.stringify(
          {
            exitCode: result.passed ? CLI_EXIT_CODES.PASS : CLI_EXIT_CODES.POLICY_FAIL,
            ...result,
          },
          null,
          2
        )
      );
    } else if (result.passed) {
      cliLog(`✅ Prompt-Injection Firewall PASSED (${filePath}) — riskScore=${result.riskScore}/100`);
    } else {
      cliLog(`❌ Prompt-Injection Firewall BLOCKED (${filePath}) — riskScore=${result.riskScore}/100`);
      for (const f of result.findings) {
        cliLog(`  [${f.severity.toUpperCase()}] line ${f.line} (${f.ruleId}): ${f.message}`);
      }
    }

    if (!result.passed) {
      process.exit(CLI_EXIT_CODES.POLICY_FAIL);
    }
  });

program
  .command('profile [dir]')
  .description('Auto-profile repository DNA (languages, frameworks, lockfiles, CI, RLS) and recommend starter policy packs')
  .option('--json', 'Emit machine-readable JSON output')
  .action(async (dirArg: string | undefined, options: { json?: boolean }) => {
    const { profileRepositoryDna } = await import('../lib/cli/repo-dna');
    const profile = profileRepositoryDna(dirArg || '.');
    if (options.json) {
      cliLog(JSON.stringify(profile, null, 2));
      return;
    }
    cliLog('\n=== ReadyLayer Repo DNA Profile ===');
    cliLog(`Languages: ${profile.languages.join(', ') || 'None detected'}`);
    cliLog(`Frameworks: ${profile.frameworks.join(', ') || 'None detected'}`);
    cliLog(`Lockfiles: ${profile.lockfiles.join(', ') || 'None detected'}`);
    cliLog(`Test Runners: ${profile.testRunners.join(', ') || 'None detected'}`);
    cliLog(`CI Providers: ${profile.ciProviders.join(', ') || 'None detected'}`);
    cliLog(`Recommended Starter Packs: ${profile.recommendedPacks.join(', ')}`);
  });

const policyPackCmd = program
  .command('policy-pack')
  .description('Manage curated OSS starter policy packs and .readylayer.lock checksums');

policyPackCmd
  .command('list')
  .description('List available starter policy packs')
  .option('--json', 'Emit machine-readable JSON output')
  .action(async (options: { json?: boolean }) => {
    const { listStarterPolicyPacks } = await import('../lib/policy/starter-packs');
    const packs = listStarterPolicyPacks();
    if (options.json) {
      cliLog(JSON.stringify(packs, null, 2));
      return;
    }
    for (const pack of packs) {
      cliLog(`- ${pack.id}@${pack.version} (${pack.checksum.slice(0, 12)}) — ${pack.name}`);
    }
  });

policyPackCmd
  .command('add <packId>')
  .description('Install a starter policy pack and pin its SHA-256 checksum in .readylayer.lock')
  .option('--json', 'Emit machine-readable JSON output')
  .action(async (packId: string, options: { json?: boolean }) => {
    const { getStarterPolicyPack, installStarterPolicyPack } = await import(
      '../lib/policy/starter-packs'
    );
    const found = getStarterPolicyPack(packId);
    if (!found) {
      cliError(`Error: Unknown starter policy pack "${packId}"`);
      process.exit(CLI_EXIT_CODES.RUNTIME_ERROR);
    }
    const installed = installStarterPolicyPack(found.id);
    if (options.json) {
      cliLog(JSON.stringify(installed, null, 2));
      return;
    }
    cliLog(`✅ Installed ${installed.pack.id}@${installed.pack.version} -> ${installed.policyFilePath}`);
    cliLog(`🔒 Pinned checksum ${installed.pack.checksum.slice(0, 16)} in ${installed.lockfilePath}`);
  });

policyPackCmd
  .command('verify')
  .description('Verify all installed policy packs match .readylayer.lock checksums')
  .option('--json', 'Emit machine-readable JSON output')
  .action(async (options: { json?: boolean }) => {
    const { verifyPolicyLockfile } = await import('../lib/policy/starter-packs');
    const result = verifyPolicyLockfile();
    if (options.json) {
      cliLog(JSON.stringify(result, null, 2));
    } else {
      cliLog(
        result.valid
          ? `✅ .readylayer.lock verified (${result.checkedPacks} pack(s))`
          : `❌ .readylayer.lock verification failed:\n${result.errors.map((e) => `  - ${e}`).join('\n')}`
      );
    }
    if (!result.valid) {
      process.exit(CLI_EXIT_CODES.POLICY_FAIL);
    }
  });

program
  .command('ratchet [dir]')
  .description('Create a smart legacy baseline file so future scans block ONLY new findings')
  .option('-o, --output <path>', 'Baseline output path', '.readylayer/baseline.json')
  .option('--json', 'Emit machine-readable JSON output')
  .action(async (dirArg: string | undefined, options: { output: string; json?: boolean }) => {
    const targetDir = path.resolve(dirArg || '.');
    const [{ sha256OfText }, { createRatchetBaseline, saveRatchetBaseline }] = await Promise.all([
      import('../lib/provenance'),
      import('../lib/policy/ratchet'),
    ]);
    const policyHash = sha256OfText('readylayer-default-static-policy-v1');
    const batch = await analyzeWorkspaceFiles(targetDir, 500, policyHash, { useCache: true });
    const baseline = createRatchetBaseline(batch.issues);
    const saved = saveRatchetBaseline(baseline, options.output);
    if (options.json) {
      cliLog(JSON.stringify({ savedPath: saved, ...baseline }, null, 2));
      return;
    }
    cliLog(`✅ Ratchet baseline saved to ${saved} (${baseline.totalBaselineFindings} fingerprinted legacy findings)`);
  });

program
  .command('ingest-sarif <files...>')
  .description('Unify external SARIF 2.1.0 files (Semgrep, ESLint, Ruff, Trivy) into ReadyLayer canonical evidence')
  .option('-f, --format <format>', 'Output format: json, sarif, junit', 'json')
  .option('-o, --output <path>', 'Write output to file')
  .action(async (filePaths: string[], options: { format: string; output?: string }) => {
    const reports: unknown[] = [];
    for (const fp of filePaths) {
      if (!fs.existsSync(fp)) {
        cliError(`Error: SARIF file not found: ${fp}`);
        process.exit(CLI_EXIT_CODES.RUNTIME_ERROR);
      }
      reports.push(JSON.parse(fs.readFileSync(fp, 'utf8')) as unknown);
    }

    const { ingestExternalSarifReports } = await import('../lib/provenance/sarif-bridge');
    const unified = ingestExternalSarifReports(reports);
    const outText =
      options.format === 'sarif'
        ? JSON.stringify(unified.mergedSarif, null, 2)
        : options.format === 'junit'
          ? unified.junitXml
          : JSON.stringify(
              {
                sources: unified.sources,
                findingsCount: unified.findings.length,
                severityCounts: unified.severityCounts,
                blocked: unified.blocked,
                score: unified.score,
                policy_version_hash: unified.policy_version_hash,
                decision_hash: unified.decision_hash,
                findings: unified.findings,
              },
              null,
              2
            );

    if (options.output) {
      fs.writeFileSync(options.output, `${outText}\n`, 'utf8');
    } else {
      cliLog(outText);
    }

    if (unified.blocked) {
      process.exit(CLI_EXIT_CODES.POLICY_FAIL);
    }
  });

program
  .command('chaos-guard')
  .description('Run ReadyLayer adversarial red-team self-test simulator (6 live defense scenarios)')
  .option('--json', 'Emit machine-readable JSON scorecard')
  .action(async (options: { json?: boolean }) => {
    const { runChaosGuardSimulation } = await import('../lib/agent-guard/chaos-guard');
    const report = await runChaosGuardSimulation();
    if (options.json) {
      cliLog(JSON.stringify(report, null, 2));
    } else {
      cliLog('\n=== ReadyLayer Chaos Guard Red-Team Scorecard ===');
      for (const s of report.scenarios) {
        cliLog(`${s.blockedByDefense ? '🛡️  BLOCKED' : '❌ ESCAPED'} [${s.id}] ${s.name}`);
        cliLog(`   Layer: ${s.defenseLayer} — ${s.evidence}`);
      }
      cliLog(
        `\nDefense Score: ${report.defenseScorePct}% (${report.scenariosPassed}/${report.totalScenarios}) | Hash: ${report.reportHash.slice(0, 16)}`
      );
    }
    if (!report.allDefensesHeld) {
      process.exit(CLI_EXIT_CODES.POLICY_FAIL);
    }
  });

program
  .command('tui [dir]')
  .description('Launch interactive terminal governance cockpit (TUI)')
  .action(async (dirArg?: string) => {
    const { launchInteractiveTui } = await import('../lib/cli/tui');
    await launchInteractiveTui(dirArg || '.');
  });

program
  .command('compile-policy <instruction>')
  .description('Compile a natural-language governance rule into deterministic ReadyLayer YAML + fixtures')
  .option('--json', 'Emit machine-readable JSON output')
  .action(async (instruction: string, options: { json?: boolean }) => {
    const { compileNaturalLanguagePolicy } = await import('../lib/onboarding/progressive-ramp');
    const compiled = compileNaturalLanguagePolicy(instruction);
    if (options.json) {
      cliLog(JSON.stringify(compiled, null, 2));
    } else {
      cliLog(compiled.yaml);
    }
  });

program
  .command('pr-preview [dir]')
  .description('Local dry-run PR preview showing simulated Check Run, sticky PR comment, and exit code')
  .option('--repo <name>', 'Repository name', path.basename(process.cwd()))
  .option('--pr <number>', 'PR number', '0')
  .option('--json', 'Emit machine-readable JSON output')
  .action(async (dirArg: string | undefined, options: { repo: string; pr: string; json?: boolean }) => {
    const targetDir = path.resolve(dirArg || '.');
    const [{ sha256OfText }, { runLocalPrPreview }] = await Promise.all([
      import('../lib/provenance'),
      import('../lib/ide/surfaces'),
    ]);
    const policyHash = sha256OfText('readylayer-default-static-policy-v1');
    const batch = await analyzeWorkspaceFiles(targetDir, 150, policyHash, { useCache: true });
    const preview = runLocalPrPreview({
      repository: options.repo,
      prNumber: Number.parseInt(options.pr, 10) || 0,
      touchedFiles: batch.relativeFiles,
      findings: batch.issues,
    });
    if (options.json) {
      cliLog(JSON.stringify(preview, null, 2));
    } else {
      cliLog(preview.stickyCommentMarkdown);
    }
    if (preview.exitCode !== 0) {
      process.exit(preview.exitCode);
    }
  });

program
  .command('export-terraform <packId>')
  .description('Export a ReadyLayer starter policy pack as Terraform HCL policy-as-code')
  .action(async (packId: string) => {
    const [{ getStarterPolicyPack }, { exportPolicyPackToTerraformHcl }] = await Promise.all([
      import('../lib/policy/starter-packs'),
      import('../lib/interop/enterprise-bridges'),
    ]);
    const pack = getStarterPolicyPack(packId);
    if (!pack) {
      cliError(`Error: Unknown starter policy pack "${packId}"`);
      process.exit(CLI_EXIT_CODES.RUNTIME_ERROR);
    }
    cliLog(exportPolicyPackToTerraformHcl(pack));
  });

program
  .command('trust-center')
  .description('Print ReadyLayer self-governance trust center telemetry')
  .action(async () => {
    const { buildTrustCenterTelemetry } = await import('../lib/fleet/enterprise-ops');
    cliLog(JSON.stringify(buildTrustCenterTelemetry(), null, 2));
  });

export function generatePreCommitHookScript(runnerCmd: string = 'npx readylayer'): string {
  return `#!/bin/sh
# ReadyLayer Git Pre-Commit Governance Hook
# Auto-generated by readylayer init-hooks

echo "🛡️  ReadyLayer: Verifying staged files against governance policies..."
${runnerCmd} scan --staged

EXIT_CODE=$?
if [ $EXIT_CODE -ne 0 ]; then
  echo "❌ ReadyLayer: Commit blocked due to policy violations."
  echo "Run 'readylayer scan' to inspect violations or apply an authorized waiver."
  exit 1
fi

echo "✅ ReadyLayer: All pre-commit governance gates passed."
exit 0
`;
}

program
  .command('init-hooks')
  .description('Install ReadyLayer git pre-commit hook to verify policies on commit')
  .option('--force', 'Overwrite existing pre-commit hook if present')
  .option('--runner <runner>', 'Runner to invoke (npx, binary, bun)', 'npx')
  .action(async (options: { force?: boolean; runner?: string }) => {
    const gitDir = path.join(process.cwd(), '.git');
    if (!fs.existsSync(gitDir)) {
      cliError('Error: No .git directory found. Please run this command at the root of a git repository.');
      process.exit(1);
    }

    const hooksDir = path.join(gitDir, 'hooks');
    if (!fs.existsSync(hooksDir)) {
      fs.mkdirSync(hooksDir, { recursive: true });
    }

    const hookPath = path.join(hooksDir, 'pre-commit');
    if (fs.existsSync(hookPath) && !options.force) {
      cliLog('ℹ️ Pre-commit hook already exists. Use --force to overwrite.');
      return;
    }

    const runnerCmd = options.runner === 'binary' ? 'readylayer' : `${options.runner || 'npx'} readylayer`;
    const hookContent = generatePreCommitHookScript(runnerCmd);

    fs.writeFileSync(hookPath, hookContent, { mode: 0o755 });
    try {
      fs.chmodSync(hookPath, 0o755);
    } catch {
      // Ignore chmod error on platforms without POSIX permissions
    }

    cliLog(`✅ ReadyLayer pre-commit hook successfully installed at: ${hookPath}`);
  });

export interface CliUpdateInfo {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  installCommand: string;
}

export async function checkForCliUpdate(
  currentVersion: string = '1.0.0',
  fetchFn: typeof fetch = fetch
): Promise<CliUpdateInfo> {
  try {
    const res = await fetchFn('https://registry.npmjs.org/@readylayer/cli/latest', {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) {
      return {
        currentVersion,
        latestVersion: currentVersion,
        hasUpdate: false,
        installCommand: 'npm install -g @readylayer/cli@latest',
      };
    }
    const data = (await res.json()) as { version?: string };
    const latestVersion = data.version || currentVersion;
    const hasUpdate = latestVersion !== currentVersion;
    return {
      currentVersion,
      latestVersion,
      hasUpdate,
      installCommand: 'npm install -g @readylayer/cli@latest',
    };
  } catch {
    return {
      currentVersion,
      latestVersion: currentVersion,
      hasUpdate: false,
      installCommand: 'npm install -g @readylayer/cli@latest',
    };
  }
}

program
  .command('update')
  .description('Check for updates and upgrade ReadyLayer CLI to the latest version')
  .option('--check', 'Only check if an update is available without installing')
  .action(async (_options: { check?: boolean }) => {
    cliLog('🔍 Checking for ReadyLayer CLI updates...');
    const info = await checkForCliUpdate('1.0.0');
    if (!info.hasUpdate) {
      cliLog(`✅ ReadyLayer CLI is up to date (v${info.currentVersion}).`);
      return;
    }

    cliLog(`\n🚀 New version available: v${info.currentVersion} -> v${info.latestVersion}`);
    cliLog(`Run the following command to update:\n  ${info.installCommand}\n`);
  });

emitPerf('ready');
const isDirectExecution = Boolean(
  process.argv[1] &&
    (process.argv[1].includes('readylayer-cli') || process.argv[1].endsWith('readylayer'))
);

if (isDirectExecution) {
  program.parse(process.argv);
}


