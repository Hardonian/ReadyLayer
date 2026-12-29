#!/usr/bin/env node
/**
 * ReadyLayer Zero-Secret GitHub Action Entrypoint (#15)
 *
 * Runs deterministic ReadyLayer governance scans with zero external credentials,
 * populates $GITHUB_OUTPUT and $GITHUB_STEP_SUMMARY, and writes SARIF/JSON/SVG artifacts.
 */

import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

function appendGithubOutput(entries) {
  const outputPath = process.env.GITHUB_OUTPUT;
  if (!outputPath) return;
  const lines = Object.entries(entries).map(([k, v]) => `${k}=${String(v)}`);
  fs.appendFileSync(outputPath, `${lines.join('\n')}\n`, 'utf8');
}

function appendStepSummary(markdown) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;
  fs.appendFileSync(summaryPath, `${markdown}\n`, 'utf8');
}

function runCli(actionPath, args) {
  const cliPath = path.join(actionPath, 'cli', 'readylayer-cli.ts');
  const npxBin = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  return spawnSync(npxBin, ['tsx', cliPath, ...args], {
    encoding: 'utf8',
    shell: false,
    env: process.env,
    maxBuffer: 20 * 1024 * 1024,
  });
}

function main() {
  const actionPath = process.env.ACTION_PATH || process.cwd();
  const targetPath = process.env.INPUT_PATH || '.';
  const policyPath = process.env.INPUT_POLICY || '';
  const format = process.env.INPUT_FORMAT || 'sarif';
  const outputFile = process.env.INPUT_OUTPUT_FILE || 'readylayer.sarif';
  const generateCert = process.env.INPUT_GENERATE_CERTIFICATE !== 'false';
  const saveSnapshot = process.env.INPUT_SAVE_SNAPSHOT !== 'false';
  const failOnFindings = process.env.INPUT_FAIL_ON_FINDINGS !== 'false';

  const baseArgs = ['scan', targetPath, '--json'];
  if (policyPath) {
    baseArgs.push('--policy', policyPath);
  }
  if (saveSnapshot) {
    baseArgs.push('--save-snapshot');
  }

  const jsonRun = runCli(actionPath, baseArgs);
  if (!jsonRun.stdout || !jsonRun.stdout.trim()) {
    process.stderr.write(jsonRun.stderr || 'ReadyLayer CLI produced no output\n');
    process.exit(1);
  }

  let report;
  try {
    report = JSON.parse(jsonRun.stdout);
  } catch (err) {
    process.stderr.write(`Failed to parse ReadyLayer JSON report: ${String(err)}\n`);
    process.exit(1);
  }

  // Write primary output file in requested format
  let sarifFile = '';
  if (format === 'sarif') {
    const sarifArgs = ['scan', targetPath, '--format', 'sarif'];
    if (policyPath) sarifArgs.push('--policy', policyPath);
    const sarifRun = runCli(actionPath, sarifArgs);
    fs.writeFileSync(outputFile, sarifRun.stdout || '{}', 'utf8');
    sarifFile = outputFile;
  } else if (format === 'junit') {
    const junitArgs = ['scan', targetPath, '--format', 'junit'];
    if (policyPath) junitArgs.push('--policy', policyPath);
    const junitRun = runCli(actionPath, junitArgs);
    fs.writeFileSync(outputFile, junitRun.stdout || '', 'utf8');
  } else {
    fs.writeFileSync(outputFile, JSON.stringify(report, null, 2), 'utf8');
  }

  // Optionally generate SVG Merge Confidence Certificate
  let certPath = '';
  if (generateCert) {
    certPath = 'readylayer-certificate.svg';
    const certArgs = [
      'cert',
      '--repo',
      process.env.GITHUB_REPOSITORY || path.basename(process.cwd()),
      '--sha',
      process.env.GITHUB_SHA || 'HEAD',
      '--score',
      String(report.score ?? 100),
      '--verdict',
      report.isBlocked ? 'BLOCKED' : 'PASSED',
      '--decision',
      String(report.decision_hash || '0000000000000000'),
      '--policy',
      String(report.policy_version_hash || '0000000000000000'),
      '--issues',
      String(report.issuesCount ?? 0),
      '--output',
      certPath,
    ];
    runCli(actionPath, certArgs);
  }

  const passed = !report.isBlocked;
  const counts = report.severityCounts || { critical: 0, high: 0, medium: 0, low: 0 };

  appendGithubOutput({
    'total-issues': report.issuesCount ?? 0,
    'critical-issues': counts.critical ?? 0,
    'high-issues': counts.high ?? 0,
    score: report.score ?? 100,
    passed: passed ? 'true' : 'false',
    'policy-version-hash': report.policy_version_hash || '',
    'decision-hash': report.decision_hash || '',
    'sarif-file': sarifFile,
    'certificate-svg': certPath,
  });

  const statusBadge = passed ? '✅ PASSED' : '❌ BLOCKED';
  appendStepSummary(
    [
      `## ReadyLayer Governance Gate — ${statusBadge}`,
      '',
      '| Metric | Value |',
      '|---|---|',
      `| **Readiness Score** | \`${report.score ?? 100}/100\` |`,
      `| **Files Scanned** | \`${report.filesScanned ?? 0}\` |`,
      `| **Findings** | Critical: \`${counts.critical ?? 0}\` · High: \`${counts.high ?? 0}\` · Medium: \`${counts.medium ?? 0}\` · Low: \`${counts.low ?? 0}\` |`,
      `| **Policy Version Hash** | \`${String(report.policy_version_hash || '').slice(0, 16)}\` |`,
      `| **Decision Hash** | \`${String(report.decision_hash || '').slice(0, 16)}\` |`,
      '',
      `> Replay deterministically offline: \`readylayer replay ${String(report.decision_hash || '').slice(0, 16)}\``,
    ].join('\n')
  );

  if (failOnFindings && !passed) {
    process.exit(2);
  }
}

main();
