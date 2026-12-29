import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { callTool, getTools } from '@/lib/mcp/server';
import { generateAutofixes } from '@/lib/autofix';
import {
  createDecisionSnapshot,
  loadDecisionSnapshot,
  replayDecisionSnapshot,
  saveDecisionSnapshot,
} from '@/lib/provenance/replay';
import {
  createSigstoreDsseBundle,
  detectAmbientCiOidcContext,
  parseOidcJwtClaims,
  verifySigstoreDsseBundle,
} from '@/lib/agent-guard/sigstore-oidc';
import { evaluateAgentBlastRadius, generateInTotoAttestation } from '@/lib/agent-guard';
import { IncrementalScanCache } from '@/lib/cache/incremental-scan-cache';
import { renderMergeConfidenceCertificateSvg } from '@/lib/cultural-artifacts/certificate-svg';
import { ReadyLayerLspEngine } from '@/lib/lsp/server';
import { distillIncidentToPolicyRule } from '@/lib/policy/incident-distiller';
import { computeModelShowdownLeaderboard } from '@/lib/benchmarks/model-showdown';
import { StaticAnalysisService } from '@/services/static-analysis';

describe('First-10 Roadmap Implementation Suite', () => {
  it('#1 MCP Pre-Tool & Post-Edit Guard Hooks expose all guard tools and block risky edits', async () => {
    const toolNames = getTools().map((t) => t.name);
    expect(toolNames).toContain('readylayer.preflight_check');
    expect(toolNames).toContain('readylayer.post_edit_verify');
    expect(toolNames).toContain('readylayer.autofix_code');
    expect(toolNames).toContain('readylayer.replay_decision');
    expect(toolNames).toContain('readylayer.distill_rule');

    const syntheticKey = ['sk', 'proj', '1234567890abcdefghijklmnop'].join('-');
    const preflightRes = await callTool('readylayer.preflight_check', {
      filePaths: ['supabase/migrations/2026_rls.sql'],
      diff: `+const key = "${syntheticKey}";`,
    });
    const preflight = JSON.parse(preflightRes.content[0].text) as {
      decision: string;
      decision_hash: string;
      secrets: { secretsFound: number };
    };
    expect(preflight.decision).toBe('BLOCKED');
    expect(preflight.decision_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(preflight.secrets.secretsFound).toBeGreaterThan(0);

    const postEditRes = await callTool('readylayer.post_edit_verify', {
      filePath: 'src/utils.ts',
      content: 'export function parse(x: any) { return eval(x); }\n',
    });
    const postEdit = JSON.parse(postEditRes.content[0].text) as {
      decision: string;
      issuesCount: number;
      autofix: { availablePatches: number };
    };
    expect(postEdit.issuesCount).toBeGreaterThan(0);
    expect(postEdit.autofix.availablePatches).toBeGreaterThan(0);

    // Supports crates ecosystem in scan_package
    const crateRes = await callTool('readylayer.scan_package', {
      packageName: 'serde',
      ecosystem: 'crates',
    });
    const crate = JSON.parse(crateRes.content[0].text) as { ecosystem: string; riskLevel: string };
    expect(crate.ecosystem).toBe('crates');
    expect(crate.riskLevel).toBe('SAFE');
  });

  it('#12 Autofix Engine generates deterministic patches, unified diffs, and GitHub suggestions', async () => {
    const code = [
      'export function run(input: any) {',
      '  const data = input as any;',
      '  return eval(data);',
      '}',
    ].join('\n');

    const analyzer = new StaticAnalysisService();
    const issues = await analyzer.analyze('src/unsafe.ts', code);
    const fix = generateAutofixes('src/unsafe.ts', code, issues);

    expect(fix.changed).toBe(true);
    expect(fix.patches.length).toBeGreaterThan(0);
    expect(fix.patchedContent).not.toBe(code);
    expect(fix.unifiedDiff).toContain('--- a/src/unsafe.ts');
    expect(fix.patches[0].githubSuggestion).toContain('```suggestion');
  });

  it('#21 Decision Replay persists snapshots and proves byte-for-byte hash parity (and catches tampering)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rl-replay-'));
    try {
      const files = [{ path: 'src/clean.ts', content: 'export const sum = (a: number, b: number): number => a + b;\n' }];
      const analyzer = new StaticAnalysisService();
      const findings = await analyzer.analyze(files[0].path, files[0].content);
      const snapshot = createDecisionSnapshot({
        policySource: 'readylayer-default-static-policy-v1',
        files,
        findings,
        blocked: false,
        score: 100,
      });

      const savedPath = saveDecisionSnapshot(snapshot, tmpDir);
      expect(fs.existsSync(savedPath)).toBe(true);

      const loaded = loadDecisionSnapshot(snapshot.decision_hash.slice(0, 12), tmpDir);
      const verified = await replayDecisionSnapshot(loaded);
      expect(verified.verified).toBe(true);
      expect(verified.recomputedDecisionHash).toBe(snapshot.decision_hash);
      expect(verified.fileIntegrityVerified).toBe(true);

      // Tampering with snapshot file content must fail verification
      const tampered = {
        ...loaded,
        files: [{ ...loaded.files[0], content: 'export const sum = () => eval("1+1");' }],
      };
      const tamperedResult = await replayDecisionSnapshot(tampered);
      expect(tamperedResult.verified).toBe(false);
      expect(tamperedResult.fileIntegrityVerified).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('#41 Sigstore DSSE / Keyless OIDC bundle signs and verifies offline with Ed25519 + OIDC claims', () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();

    const blast = evaluateAgentBlastRadius(['src/app.ts']);
    const statement = generateInTotoAttestation({
      commitSha: 'a'.repeat(40),
      diffContent: '+export const ok = true;',
      agent: { id: 'claude-code', model: 'claude-sonnet' },
      blastRadius: blast,
      signing: { algorithm: 'ed25519', privateKey: privPem },
    });

    const oidc = detectAmbientCiOidcContext({
      GITHUB_ACTIONS: 'true',
      GITHUB_REPOSITORY: 'Hardonian/ReadyLayer',
      GITHUB_REF: 'refs/heads/main',
      GITHUB_SHA: 'a'.repeat(40),
      GITHUB_ACTOR: 'octocat',
    });
    expect(oidc?.issuer).toBe('https://token.actions.githubusercontent.com');

    // Parse synthetic JWT payload claims
    const jwtPayload = Buffer.from(
      JSON.stringify({
        iss: 'https://token.actions.githubusercontent.com',
        sub: 'repo:Hardonian/ReadyLayer:ref:refs/heads/main',
        repository: 'Hardonian/ReadyLayer',
      })
    ).toString('base64url');
    const parsedClaims = parseOidcJwtClaims(`eyJhbGciOiJSUzI1NiJ9.${jwtPayload}.sig`);
    expect(parsedClaims.repository).toBe('Hardonian/ReadyLayer');

    const bundle = createSigstoreDsseBundle({
      statement,
      signing: { algorithm: 'ed25519', privateKey: privPem },
      oidcIdentity: oidc,
    });

    const ok = verifySigstoreDsseBundle(
      bundle,
      { algorithm: 'ed25519', publicKey: pubPem },
      { issuer: 'https://token.actions.githubusercontent.com', repository: 'Hardonian/ReadyLayer' }
    );
    expect(ok.valid).toBe(true);
    expect(ok.oidcIdentity?.repository).toBe('Hardonian/ReadyLayer');

    const wrongRepo = verifySigstoreDsseBundle(
      bundle,
      { algorithm: 'ed25519', publicKey: pubPem },
      { repository: 'evil/repo' }
    );
    expect(wrongRepo.valid).toBe(false);
  });

  it('#52 Content-Addressed Incremental Scan Cache caches and invalidates on content/policy change', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rl-cache-'));
    try {
      const cache = new IncrementalScanCache({ cacheDir: tmpDir });
      const key1 = IncrementalScanCache.computeKey('src/a.ts', 'const a = 1;', 'policy-v1');
      const key2 = IncrementalScanCache.computeKey('src/a.ts', 'const a = 2;', 'policy-v1');
      const key3 = IncrementalScanCache.computeKey('src/a.ts', 'const a = 1;', 'policy-v2');
      expect(key1).not.toBe(key2);
      expect(key1).not.toBe(key3);

      expect(cache.get(key1)).toBeNull();
      cache.set(key1, []);
      cache.flush();

      const reloaded = new IncrementalScanCache({ cacheDir: tmpDir });
      expect(reloaded.get(key1)).toEqual([]);
      expect(reloaded.getStats().hits).toBe(1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('#61 Universal LSP Engine emits diagnostics, Explain-This-Rule hover cards, and quick-fix code actions', async () => {
    const lsp = new ReadyLayerLspEngine();
    const uri = 'file:///workspace/src/demo.ts';
    const content = 'export function unsafe(x: any) { return eval(x); }\n';

    const diagnostics = await lsp.analyzeDocument(uri, content);
    expect(diagnostics.length).toBeGreaterThan(0);
    expect(diagnostics[0].source).toBe('readylayer');

    const hover = lsp.getHover(uri, { line: 0, character: 10 });
    expect(hover?.contents.value).toContain('ReadyLayer Rule');
    expect(hover?.contents.value).toContain('Blast Radius Perimeter');

    const actions = lsp.getCodeActions(uri, {
      start: { line: 0, character: 0 },
      end: { line: 0, character: 50 },
    });
    expect(actions.length).toBeGreaterThan(0);
    expect(actions[0].kind).toBe('quickfix');
    expect(actions[0].edit.changes[uri]).toHaveLength(1);
  });

  it('#81 Shareable SVG Merge Confidence Certificates escape untrusted input and render dark/light themes', () => {
    const svg = renderMergeConfidenceCertificateSvg({
      repository: 'Hardonian/<script>ReadyLayer</script>',
      prNumber: 42,
      commitSha: 'abcdef123456',
      score: 96,
      verdict: 'PASSED',
      blastRadiusTier: 'TIER_2_APPLICATION',
      decisionHash: 'd'.repeat(64),
      policyVersionHash: 'e'.repeat(64),
      issuesCount: 0,
      theme: 'dark',
    });

    expect(svg).toContain('<svg ');
    expect(svg).not.toContain('<script>');
    expect(svg).toContain('&lt;script&gt;ReadyLayer&lt;/script&gt;');
    expect(svg).toContain('VERIFIED PASS');
    expect(svg).toContain('dddddddddddddddd');
  });

  it('#31 Post-Incident Rule Auto-Distiller turns an outage diff into a deterministic YAML rule + passing test', () => {
    const distilled = distillIncidentToPolicyRule({
      incidentId: 'INC-2026-402',
      title: 'Missing FORCE ROW LEVEL SECURITY on tenant migration',
      badDiff: [
        '+++ b/supabase/migrations/20260401_new_table.sql',
        '+ALTER TABLE "TenantSecret" ENABLE ROW LEVEL SECURITY;',
      ].join('\n'),
      severity: 'critical',
    });

    expect(distilled.ruleId).toContain('inc-2026-402');
    expect(distilled.action).toBe('block');
    expect(distilled.yamlSnippet).toContain('severity: "critical"');

    const regex = new RegExp(distilled.pattern, 'm');
    expect(regex.test(distilled.testFixtures.positiveRegressionSnippet)).toBe(true);
    expect(regex.test(distilled.testFixtures.negativeCleanSnippet)).toBe(false);
  });

  it('#88 AI Model Showdown produces deterministic ranked leaderboard hashes', () => {
    const observations = [
      {
        runId: 'r1',
        agent: 'claude-code',
        model: 'claude-sonnet-4',
        provider: 'anthropic',
        passedFirstPass: true,
        score: 98,
        criticalIssues: 0,
        highIssues: 0,
        slopsquattingAlerts: 0,
        tier0Violations: 0,
        filesTouched: 3,
        durationMs: 1200,
      },
      {
        runId: 'r2',
        agent: 'cursor',
        model: 'gpt-4o',
        provider: 'openai',
        passedFirstPass: false,
        score: 62,
        criticalIssues: 1,
        highIssues: 1,
        slopsquattingAlerts: 1,
        tier0Violations: 1,
        filesTouched: 5,
        durationMs: 1500,
      },
    ];

    const board1 = computeModelShowdownLeaderboard(observations);
    const board2 = computeModelShowdownLeaderboard([observations[1], observations[0]]);
    expect(board1.leaderboardHash).toBe(board2.leaderboardHash);
    expect(board1.entries[0].model).toBe('claude-sonnet-4');
    expect(board1.entries[0].rank).toBe(1);
    expect(board1.entries[1].rank).toBe(2);
  });

  it('#15 Zero-Secret GitHub Action defines outputs and points to entrypoint script', () => {
    const actionYaml = fs.readFileSync(path.join(process.cwd(), 'action.yml'), 'utf8');
    expect(actionYaml).toContain('scripts/github-action-entrypoint.mjs');
    expect(actionYaml).toContain('decision-hash:');
    expect(actionYaml).toContain('policy-version-hash:');
    expect(actionYaml).toContain('certificate-svg:');
    expect(actionYaml).toContain('upload-sarif');
    expect(fs.existsSync(path.join(process.cwd(), 'scripts', 'github-action-entrypoint.mjs'))).toBe(
      true
    );
  });
});
