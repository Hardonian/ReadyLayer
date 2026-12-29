/**
 * Curated OSS Starter Policy Packs (#14) & Cryptographic Policy Pinning (#49)
 *
 * Provides one-command installable policy packs (`soc2-baseline`, `hipaa-guard`,
 * `nextjs-strict`, `ai-slop-shield`, `fintech-dual-custody`) and pins their
 * exact SHA-256 checksums in `.readylayer.lock` so policy updates are code-reviewed.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { z } from 'zod';
import { sha256OfJson, stableStringify } from '../provenance';

export type StarterPackId =
  | 'soc2-baseline'
  | 'hipaa-guard'
  | 'nextjs-strict'
  | 'ai-slop-shield'
  | 'fintech-dual-custody';

export interface StarterPolicyRuleSpec {
  id: string;
  severity: 'critical' | 'high' | 'medium' | 'low';
  action: 'block' | 'warn';
  description: string;
}

export interface StarterPolicyPack {
  id: StarterPackId;
  version: string;
  name: string;
  description: string;
  frameworks: string[];
  rules: StarterPolicyRuleSpec[];
  checksum: string;
}

const RAW_PACKS: Array<Omit<StarterPolicyPack, 'checksum'>> = [
  {
    id: 'ai-slop-shield',
    version: '1.0.0',
    name: 'AI Slop & Supply-Chain Shield',
    description: 'Blocks hallucinated/slopsquatted packages, prompt-injection in AGENTS.md, type-safety erosion, and leaked secrets.',
    frameworks: ['OWASP LLM Top 10', 'SLSA'],
    rules: [
      { id: 'supply-chain.slopsquatting', severity: 'critical', action: 'block', description: 'Block hallucinated, typosquatted, or unverified URL packages.' },
      { id: 'agent-firewall.instruction-override', severity: 'critical', action: 'block', description: 'Block prompt-injection directives in repository instruction files.' },
      { id: 'security.secrets', severity: 'critical', action: 'block', description: 'Block hardcoded API keys, tokens, and private keys.' },
      { id: 'founder.type-erosion', severity: 'high', action: 'block', description: 'Disallow `as any`, `: any`, and `@ts-ignore` escapes.' },
    ],
  },
  {
    id: 'soc2-baseline',
    version: '1.0.0',
    name: 'SOC 2 Type II Change Management Baseline',
    description: 'Enforces deterministic PR evidence bundles, dual-custody on Tier-0/1 perimeter files, and verifiable decision hashes.',
    frameworks: ['SOC 2 CC8.1', 'ISO 27001'],
    rules: [
      { id: 'blast-radius.tier-0-dual-custody', severity: 'critical', action: 'block', description: 'Require dual-custody review on CI, auth, crypto, and RLS policy edits.' },
      { id: 'security.sql-injection', severity: 'critical', action: 'block', description: 'Block unsafe SQL string interpolation and `$queryRawUnsafe`.' },
      { id: 'governance.evidence-attestation', severity: 'high', action: 'block', description: 'Require reproducible `policy_version_hash` and `decision_hash` on merged PRs.' },
    ],
  },
  {
    id: 'hipaa-guard',
    version: '1.0.0',
    name: 'HIPAA PHI & Tenant Isolation Guard',
    description: 'Enforces strict RLS (`ENABLE` + `FORCE ROW LEVEL SECURITY`), structured log redaction, and encryption-at-rest hygiene.',
    frameworks: ['HIPAA Security Rule', 'SOC 2'],
    rules: [
      { id: 'database.rls-force-required', severity: 'critical', action: 'block', description: 'Every tenant-scoped SQL migration must enable and force RLS with WITH CHECK.' },
      { id: 'privacy.phi-log-redaction', severity: 'critical', action: 'block', description: 'Block unredacted PII/PHI or secret logging.' },
      { id: 'security.ssrf-safe-fetch', severity: 'high', action: 'block', description: 'Enforce SSRF-safe outbound HTTP fetching for external webhooks.' },
    ],
  },
  {
    id: 'nextjs-strict',
    version: '1.0.0',
    name: 'Next.js App Router Production Strict',
    description: 'Prevents server/client boundary leaks, enforces explicit image dimensions, dynamic chart splitting, and strict API error envelopes.',
    frameworks: ['Next.js 16', 'Core Web Vitals'],
    rules: [
      { id: 'founder.edge-runtime', severity: 'high', action: 'block', description: 'Guard against Node-only APIs leaking into Edge/client bundles.' },
      { id: 'security.webhook-timing-safe', severity: 'critical', action: 'block', description: 'Require raw-body timing-safe HMAC verification on webhook routes.' },
      { id: 'perf.dynamic-heavy-charts', severity: 'medium', action: 'warn', description: 'Prefer `next/dynamic` for heavy visualization dependencies.' },
    ],
  },
  {
    id: 'fintech-dual-custody',
    version: '1.0.0',
    name: 'Fintech & Ledger Dual-Custody Pack',
    description: 'Strict containment for billing, Stripe webhooks, database migrations, lockfiles, and cryptographic signing paths.',
    frameworks: ['PCI-DSS', 'SOC 2', 'EU AI Act'],
    rules: [
      { id: 'blast-radius.tier-0-dual-custody', severity: 'critical', action: 'block', description: 'Require security custodian approval for auth, crypto, and webhook ingress.' },
      { id: 'blast-radius.tier-1-persistence', severity: 'critical', action: 'block', description: 'Require DBA/senior approval for migrations, lockfiles, and billing ledger changes.' },
      { id: 'governance.in-toto-attestation', severity: 'high', action: 'block', description: 'Require signed in-toto v1.0 / DSSE provenance for release branches.' },
    ],
  },
];

export const STARTER_POLICY_PACKS: Record<StarterPackId, StarterPolicyPack> = Object.fromEntries(
  RAW_PACKS.map((pack) => [
    pack.id,
    {
      ...pack,
      checksum: sha256OfJson(pack),
    },
  ])
) as Record<StarterPackId, StarterPolicyPack>;

export const PolicyLockfileSchema = z.object({
  lockfileVersion: z.literal(1),
  updatedAt: z.string().min(1),
  packs: z.record(
    z.string(),
    z.object({
      id: z.string().min(1),
      version: z.string().min(1),
      checksum: z.string().regex(/^[a-f0-9]{64}$/i),
    })
  ),
});

export type PolicyLockfile = z.infer<typeof PolicyLockfileSchema>;

export function listStarterPolicyPacks(): StarterPolicyPack[] {
  return Object.values(STARTER_POLICY_PACKS).sort((a, b) => a.id.localeCompare(b.id));
}

export function getStarterPolicyPack(id: string): StarterPolicyPack | null {
  if (id in STARTER_POLICY_PACKS) {
    return STARTER_POLICY_PACKS[id as StarterPackId];
  }
  return null;
}

/**
 * Install a starter policy pack into `.readylayer/policies/<id>.json` and pin its
 * cryptographic SHA-256 checksum inside `.readylayer.lock`.
 */
export function installStarterPolicyPack(
  packId: StarterPackId,
  workspaceDir: string = process.cwd()
): { pack: StarterPolicyPack; policyFilePath: string; lockfilePath: string } {
  const pack = STARTER_POLICY_PACKS[packId];
  const policyDir = path.join(workspaceDir, '.readylayer', 'policies');
  fs.mkdirSync(policyDir, { recursive: true });

  const policyFilePath = path.join(policyDir, `${pack.id}.json`);
  fs.writeFileSync(policyFilePath, `${JSON.stringify(pack, null, 2)}\n`, 'utf8');

  const lockfilePath = path.join(workspaceDir, '.readylayer.lock');
  let lockfile: PolicyLockfile = {
    lockfileVersion: 1,
    updatedAt: new Date().toISOString(),
    packs: {},
  };

  if (fs.existsSync(lockfilePath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(lockfilePath, 'utf8')) as unknown;
      lockfile = PolicyLockfileSchema.parse(existing);
    } catch {
      // Rebuild cleanly if malformed
    }
  }

  lockfile.updatedAt = new Date().toISOString();
  lockfile.packs[pack.id] = {
    id: pack.id,
    version: pack.version,
    checksum: pack.checksum,
  };

  fs.writeFileSync(lockfilePath, `${JSON.stringify(lockfile, null, 2)}\n`, 'utf8');
  return { pack, policyFilePath, lockfilePath };
}

/**
 * Verify every installed policy pack matches its pinned checksum in `.readylayer.lock`.
 */
export function verifyPolicyLockfile(workspaceDir: string = process.cwd()): {
  valid: boolean;
  checkedPacks: number;
  errors: string[];
} {
  const lockfilePath = path.join(workspaceDir, '.readylayer.lock');
  if (!fs.existsSync(lockfilePath)) {
    return { valid: false, checkedPacks: 0, errors: ['Missing .readylayer.lock file'] };
  }

  const errors: string[] = [];
  let lockfile: PolicyLockfile;
  try {
    lockfile = PolicyLockfileSchema.parse(
      JSON.parse(fs.readFileSync(lockfilePath, 'utf8')) as unknown
    );
  } catch (err) {
    return {
      valid: false,
      checkedPacks: 0,
      errors: [`Invalid .readylayer.lock schema: ${err instanceof Error ? err.message : String(err)}`],
    };
  }

  const entries = Object.values(lockfile.packs);
  for (const pinned of entries) {
    const policyFilePath = path.join(workspaceDir, '.readylayer', 'policies', `${pinned.id}.json`);
    if (!fs.existsSync(policyFilePath)) {
      errors.push(`Pinned policy pack "${pinned.id}" is missing at ${policyFilePath}`);
      continue;
    }

    try {
      const diskPack = JSON.parse(fs.readFileSync(policyFilePath, 'utf8')) as StarterPolicyPack;
      const { checksum: _ignored, ...unsignedPack } = diskPack;
      const actualChecksum = sha256OfJson(unsignedPack);
      if (actualChecksum !== pinned.checksum || diskPack.checksum !== pinned.checksum) {
        errors.push(
          `Checksum mismatch for policy pack "${pinned.id}": expected ${pinned.checksum}, got ${actualChecksum}`
        );
      }
    } catch {
      errors.push(`Failed to parse installed policy pack "${pinned.id}"`);
    }
  }

  return {
    valid: errors.length === 0,
    checkedPacks: entries.length,
    errors,
  };
}

export function serializeLockfileCanonical(lockfile: PolicyLockfile): string {
  return stableStringify(lockfile);
}
