import { describe, it, expect, vi, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  buildJUnitXml,
  buildSarifReport,
  computeDecisionHash,
  sortFindingsDeterministically,
  validateInTotoStatement,
  type CanonicalFinding,
} from '@/lib/provenance/evidence-formats';
import {
  evaluateAgentBlastRadius,
  generateInTotoAttestation,
  inspectPackage,
  scanDiffForSlopsquatting,
  verifyInTotoAttestation,
} from '@/lib/agent-guard';
import {
  assertSafeOutboundUrl,
  isPrivateOrReservedIp,
  safeFetch,
  SsrfBlockedError,
} from '@/lib/security/ssrf';
import {
  generateHmacSignature,
  secureCompare,
  verifyHmacSignature,
} from '@/lib/security/webhook-signature';
import {
  validateWebhookNonce,
  validateWebhookTimestamp,
  webhookReplayProtection,
} from '@/lib/security/webhook-replay';
import { sanitizeLogString } from '@/observability/logging';
import {
  mapWithConcurrency,
  retryWithJitter,
  TimeoutError,
  withTimeout,
} from '@/lib/utils/resilience';
import { TenantScopedRepository } from '@/lib/tenant-scoped-repository';
import { TenantIsolationError } from '@/lib/tenant-isolation';
import { prisma } from '@/lib/prisma';

describe('Phase 2: Deterministic Governance, Provenance & Supply-Chain Controls', () => {
  const findingsA: CanonicalFinding[] = [
    {
      ruleId: 'security.sql-injection',
      severity: 'critical',
      file: 'src/db/query.ts',
      line: 42,
      column: 5,
      message: 'Unsanitized query interpolation <script>&"quote"',
      fix: 'Use parameterized query',
    },
    {
      ruleId: 'quality.unused-return',
      severity: 'low',
      file: 'src/app.ts',
      line: 10,
      message: 'Ignored promise',
    },
  ];

  const findingsB: CanonicalFinding[] = [findingsA[1], findingsA[0]];

  it('produces identical decision_hash regardless of finding input order', () => {
    const policyHash = 'a'.repeat(64);
    const hash1 = computeDecisionHash({
      policyVersionHash: policyHash,
      blocked: true,
      score: 78,
      rulesFired: ['security.sql-injection', 'quality.unused-return'],
      findings: findingsA,
    });
    const hash2 = computeDecisionHash({
      policyVersionHash: policyHash,
      blocked: true,
      score: 78,
      rulesFired: ['quality.unused-return', 'security.sql-injection'],
      findings: findingsB,
    });

    expect(hash1).toMatch(/^[a-f0-9]{64}$/);
    expect(hash1).toBe(hash2);
    expect(sortFindingsDeterministically(findingsA)).toEqual(
      sortFindingsDeterministically(findingsB)
    );
  });

  it('builds schema-valid deterministic SARIF 2.1.0 and XML-escaped JUnit reports', () => {
    const policyHash = 'b'.repeat(64);
    const decisionHash = computeDecisionHash({
      policyVersionHash: policyHash,
      blocked: true,
      score: 78,
      rulesFired: ['security.sql-injection', 'quality.unused-return'],
      findings: findingsA,
    });

    const sarif1 = buildSarifReport({
      findings: findingsA,
      policyVersionHash: policyHash,
      decisionHash,
      blocked: true,
    });
    const sarif2 = buildSarifReport({
      findings: findingsB,
      policyVersionHash: policyHash,
      decisionHash,
      blocked: true,
    });

    expect(sarif1).toEqual(sarif2);
    expect(sarif1.version).toBe('2.1.0');
    expect(sarif1.runs[0].properties.policy_version_hash).toBe(policyHash);
    expect(sarif1.runs[0].properties.decision_hash).toBe(decisionHash);
    expect(sarif1.runs[0].results).toHaveLength(2);

    const junit = buildJUnitXml({
      findings: findingsA,
      policyVersionHash: policyHash,
      decisionHash,
      blocked: true,
    });
    expect(junit).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(junit).toContain(`value="${policyHash}"`);
    expect(junit).toContain(`value="${decisionHash}"`);
    expect(junit).toContain('&lt;script&gt;&amp;&quot;quote&quot;');
    expect(junit).toContain('failures="1"');
  });

  it('emits schema-valid, cryptographically verifiable in-toto v1.0 attestation with decision_hash', () => {
    const secret = 'test-attestation-hmac-secret-at-least-32-bytes-long!!';
    const blastRadius = evaluateAgentBlastRadius(['src/service.ts', 'docs/guide.md']);
    const stmt = generateInTotoAttestation({
      commitSha: 'a'.repeat(40),
      diffContent: '+console.log("ok")',
      agent: { id: 'agent-1', model: 'gemini', prompts: ['b', 'a'] },
      blastRadius,
      policyChecksum: 'c'.repeat(64),
      signing: { algorithm: 'hmac-sha256', secret, keyId: 'test-k1' },
    });

    const validated = validateInTotoStatement(stmt);
    expect(validated.predicate.governanceVerdict.policy_version_hash).toBe('c'.repeat(64));
    expect(validated.predicate.governanceVerdict.decision_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(verifyInTotoAttestation(stmt, { algorithm: 'hmac-sha256', secret })).toBe(true);
    expect(
      verifyInTotoAttestation(stmt, {
        algorithm: 'hmac-sha256',
        secret: 'wrong-secret-key-that-is-also-at-least-32-bytes!!',
      })
    ).toBe(false);
  });

  it('detects typosquatted, hallucinated, homoglyph, and unverified URL packages', () => {
    expect(inspectPackage('react', 'npm').riskLevel).toBe('SAFE');
    expect(inspectPackage('reacct', 'npm').riskLevel).toBe('HIGH');
    expect(inspectPackage('fast-auth-helper', 'npm').riskLevel).toBe('HIGH');
    expect(
      inspectPackage('react', 'npm', { versionSpecifier: 'https://evil.example/pkg.tgz' })
        .riskLevel
    ).toBe('HIGH');
    expect(inspectPackage('rеact', 'npm').riskLevel).toBe('CRITICAL'); // Cyrillic е homoglyph

    const diff = [
      'diff --git a/package.json b/package.json',
      '+++ b/package.json',
      '+  "fast-auth-v2": "^1.0.0",',
      '+  "zod": "^4.0.0",',
      'diff --git a/Cargo.toml b/Cargo.toml',
      '+++ b/Cargo.toml',
      ' [dependencies]',
      '+serd3 = "1.0"',
    ].join('\n');

    const scan = scanDiffForSlopsquatting(diff);
    expect(scan.passed).toBe(false);
    expect(scan.highCount + scan.criticalCount).toBeGreaterThanOrEqual(2);
  });

  it('gates Tier-0/1 perimeter changes (CI, auth, RLS, lockfiles) without misclassifying regular YAML', () => {
    const input = ['supabase/migrations/0001_rls_policies.sql', 'package-lock.json'];
    const snapshot = [...input];
    const evalResult = evaluateAgentBlastRadius(input);

    // Must not mutate input array
    expect(input).toEqual(snapshot);
    expect(evalResult.highestTier).toBe('TIER_0_CRITICAL');
    expect(evalResult.blockedAutonomousMerge).toBe(true);
    expect(evalResult.requiresDualCustody).toBe(true);

    // Regular non-k8s YAML should be Tier 2 application, NOT Tier 0 Kubernetes
    const yamlEval = evaluateAgentBlastRadius(['config/app-settings.yml']);
    expect(yamlEval.highestTier).toBe('TIER_2_APPLICATION');
    expect(yamlEval.blockedAutonomousMerge).toBe(false);

    // Lockfile alone must be Tier 1 and block autonomous merge
    const lockfileEval = evaluateAgentBlastRadius(['package-lock.json']);
    expect(lockfileEval.highestTier).toBe('TIER_1_PERSISTENCE');
    expect(lockfileEval.blockedAutonomousMerge).toBe(true);
  });
});

describe('Phase 3: Resilience Utilities', () => {
  it('enforces bounded timeouts, jittered retries, and ordered concurrency limits', async () => {
    await expect(
      withTimeout(
        () => new Promise<string>((resolve) => setTimeout(() => resolve('late'), 200)),
        25,
        'slow-op'
      )
    ).rejects.toBeInstanceOf(TimeoutError);

    let attempts = 0;
    const value = await retryWithJitter(
      async () => {
        attempts += 1;
        if (attempts < 3) throw new Error('transient');
        return 'ok';
      },
      { maxAttempts: 3, baseDelayMs: 5, maxDelayMs: 20 }
    );
    expect(value).toBe('ok');
    expect(attempts).toBe(3);

    let inFlight = 0;
    let maxObserved = 0;
    const outputs = await mapWithConcurrency([1, 2, 3, 4, 5, 6], 2, async (n) => {
      inFlight += 1;
      maxObserved = Math.max(maxObserved, inFlight);
      await new Promise<void>((r) => setTimeout(r, 5));
      inFlight -= 1;
      return n * 10;
    });
    expect(outputs).toEqual([10, 20, 30, 40, 50, 60]);
    expect(maxObserved).toBeLessThanOrEqual(2);
  });
});

describe('Phase 4: Security Hardening (SSRF, HMAC, Replay, Logging, RLS, Tenant Negative Tests)', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('blocks SSRF targets across IPv4/IPv6 private, loopback, metadata, internal hosts, and redirects', async () => {
    const blockedIps = [
      '127.0.0.1',
      '10.0.0.1',
      '172.16.0.5',
      '192.168.1.10',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '::1',
      'fc00::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
    ];
    for (const ip of blockedIps) {
      expect(isPrivateOrReservedIp(ip)).toBe(true);
    }
    expect(isPrivateOrReservedIp('93.184.216.34')).toBe(false);

    const blockedUrls = [
      'http://169.254.169.254/latest/meta-data/',
      'https://127.0.0.1/admin',
      'https://localhost/secret',
      'https://metadata.google.internal/computeMetadata/v1/',
      'https://service.internal/api',
      'file:///etc/passwd',
      'https://user:pass@example.com/hook',
      'http://example.com/insecure',
    ];
    for (const url of blockedUrls) {
      await expect(assertSafeOutboundUrl(url, { skipDnsLookup: true })).rejects.toBeInstanceOf(
        SsrfBlockedError
      );
    }

    // Redirect-to-metadata attack must be blocked on redirect hop
    global.fetch = vi.fn().mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: 'http://169.254.169.254/latest/meta-data/' },
      })
    );
    await expect(
      safeFetch('https://hooks.example.com/webhook', {}, { skipDnsLookup: true })
    ).rejects.toBeInstanceOf(SsrfBlockedError);
  });

  it('verifies HMAC signatures in constant time and blocks webhook replay attacks', async () => {
    const secret = 'super-secret-webhook-signing-key-2026';
    const payload = '{"event":"pull_request"}';
    const sig = generateHmacSignature(payload, secret);

    expect(secureCompare('abc123', 'abc123')).toBe(true);
    expect(secureCompare('abc123', 'abc124')).toBe(false);
    expect(secureCompare('short', 'longer')).toBe(false);
    expect(verifyHmacSignature(payload, sig, secret)).toBe(true);
    const tamperedSig = sig.slice(0, -1) + (sig.endsWith('0') ? '1' : '0');
    expect(verifyHmacSignature(payload, tamperedSig, secret)).toBe(false);

    const nonce = webhookReplayProtection.generateNonce();
    expect(validateWebhookNonce(nonce)).toBe(nonce);
    const now = Date.now();
    expect(validateWebhookTimestamp(String(now))).toBe(now);
    expect(() => validateWebhookTimestamp('not-a-timestamp')).toThrow();

    await webhookReplayProtection.clearReplayCache('github', sig);
    expect(await webhookReplayProtection.isReplay('github', sig, now, nonce)).toBe(false);
    expect(await webhookReplayProtection.isReplay('github', sig, now, nonce)).toBe(true);
    // Stale timestamp (>5 min) must be rejected
    expect(
      await webhookReplayProtection.isReplay('github', sig, now - 400_000, webhookReplayProtection.generateNonce())
    ).toBe(true);
  });

  it('redacts inline secrets, tokens, and database URLs in structured log strings', () => {
    const fakePat = ['ghp', 'abcdefghijklmnopqrstuvwxyz1234567890'].join('_');
    const leaky =
      `Failed connecting to postgresql://admin:supersecret@db.internal:5432/app with Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.sig and ${fakePat}`;
    const cleaned = sanitizeLogString(leaky);
    expect(cleaned).not.toContain('supersecret');
    expect(cleaned).not.toContain(fakePat);
    expect(cleaned).not.toContain('eyJhbGci');
    expect(cleaned).toContain('[REDACTED]');
  });

  it('enforces ENABLE and FORCE ROW LEVEL SECURITY across critical tenant tables in migrations', () => {
    const migrationPath = path.join(
      process.cwd(),
      'supabase',
      'migrations',
      '20261229000000_rls_force_and_composite_indexes.sql'
    );
    const sql = fs.readFileSync(migrationPath, 'utf-8');

    expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('FORCE ROW LEVEL SECURITY');
    expect(sql).toContain('WITH CHECK');

    const requiredTables = [
      'Repository',
      'Review',
      'PolicyPack',
      'Waiver',
      'EvidenceBundle',
      'GovernanceRun',
      'ReadyLayerRun',
      'ProvenancePack',
      'ProvenanceArtifact',
      'AuditLog',
      'OAuthState',
      'WebhookEvent',
    ];
    for (const table of requiredTables) {
      expect(sql).toContain(`'${table}'`);
    }
  });

  it('rejects cross-tenant read, update (mass-assignment), and delete in TenantScopedRepository', async () => {
    const tenantAContext = {
      tenantId: 'org-tenant-a',
      userId: 'user-a',
      organizationIds: ['org-tenant-a'],
    };

    const repoDelegate = prisma.repository as unknown as {
      findUnique: (args: unknown) => Promise<unknown>;
      update: (args: unknown) => Promise<unknown>;
      delete: (args: unknown) => Promise<unknown>;
    };

    // Simulate a DB misconfiguration returning another tenant's row on findUnique
    vi.spyOn(repoDelegate, 'findUnique').mockResolvedValueOnce({
      id: 'repo-b-1',
      organizationId: 'org-tenant-b',
      name: 'secret-repo',
    });

    const scoped = new TenantScopedRepository('repository', tenantAContext);
    await expect(scoped.findUnique({ id: 'repo-b-1' })).rejects.toBeInstanceOf(
      TenantIsolationError
    );

    // Cross-tenant delete must fail closed and NEVER call prisma.delete
    vi.spyOn(repoDelegate, 'findUnique').mockResolvedValueOnce(null);
    const deleteSpy = vi.spyOn(repoDelegate, 'delete').mockResolvedValueOnce({});
    await expect(scoped.delete('repo-b-1')).rejects.toBeInstanceOf(TenantIsolationError);
    expect(deleteSpy).not.toHaveBeenCalled();

    // Update must strip organizationId to prevent cross-tenant reassignment
    vi.spyOn(repoDelegate, 'findUnique').mockResolvedValueOnce({
      id: 'repo-a-1',
      organizationId: 'org-tenant-a',
      name: 'own-repo',
    });
    const updateSpy = vi.spyOn(repoDelegate, 'update').mockResolvedValueOnce({
      id: 'repo-a-1',
      organizationId: 'org-tenant-a',
      name: 'renamed',
    });
    await scoped.update('repo-a-1', {
      name: 'renamed',
      organizationId: 'org-tenant-b',
    });
    expect(updateSpy).toHaveBeenCalledWith({
      where: { id: 'repo-a-1' },
      data: { name: 'renamed' },
    });
  });
});
