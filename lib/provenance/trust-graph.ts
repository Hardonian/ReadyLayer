/**
 * Cryptographic Trust Graph, Merkle Transparency Log, Live Registry Verifier,
 * Compliance Evidence Packs, Entropy Secret Scanner, OCI Attestations & RLS Fuzzing
 * Covers Roadmap Items: #42, #43, #44, #45, #46, #47, #48, #50
 */

import { createHash } from 'node:crypto';
import { sha256OfJson, sha256OfText } from '../provenance';
import { safeFetch } from '../security/ssrf';
import { inspectPackage, type PackageEcosystem, type PackageInspectionResult } from '../agent-guard/package-slopsquatting';
import { verifySigstoreDsseBundle, type SigstoreDsseBundle } from '../agent-guard/sigstore-oidc';
import { generateCycloneDxAiBom, type CycloneDxAiBom, type InTotoStatement } from '../agent-guard/attestation';

// ============================================================================
// #44: Tamper-Evident Merkle Transparency Log & Inclusion Proofs
// ============================================================================

export interface MerkleProofStep {
  position: 'left' | 'right';
  hash: string;
}

export interface MerkleTree {
  root: string;
  leaves: string[];
  levels: string[][];
}

function hashPair(left: string, right: string): string {
  return createHash('sha256').update(`${left}:${right}`, 'utf8').digest('hex');
}

export function buildMerkleTree(decisionHashes: readonly string[]): MerkleTree {
  if (decisionHashes.length === 0) {
    const empty = sha256OfText('empty-merkle-tree');
    return { root: empty, leaves: [], levels: [[empty]] };
  }

  const leaves = decisionHashes.map((h) => sha256OfText(h));
  const levels: string[][] = [leaves];
  let current = leaves;

  while (current.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < current.length; i += 2) {
      const left = current[i];
      const right = current[i + 1] ?? left;
      next.push(hashPair(left, right));
    }
    levels.push(next);
    current = next;
  }

  return { root: current[0], leaves, levels };
}

export function generateMerkleInclusionProof(
  tree: MerkleTree,
  leafIndex: number
): MerkleProofStep[] {
  if (leafIndex < 0 || leafIndex >= tree.leaves.length) {
    throw new Error(`Leaf index ${leafIndex} out of bounds`);
  }
  const proof: MerkleProofStep[] = [];
  let idx = leafIndex;

  for (let levelIdx = 0; levelIdx < tree.levels.length - 1; levelIdx++) {
    const level = tree.levels[levelIdx];
    const isRight = idx % 2 === 1;
    const siblingIdx = isRight ? idx - 1 : idx + 1;
    const siblingHash = level[siblingIdx] ?? level[idx];
    proof.push({ position: isRight ? 'left' : 'right', hash: siblingHash });
    idx = Math.floor(idx / 2);
  }
  return proof;
}

export function verifyMerkleInclusionProof(
  decisionHash: string,
  proof: readonly MerkleProofStep[],
  expectedRoot: string
): boolean {
  let computed = sha256OfText(decisionHash);
  for (const step of proof) {
    computed = step.position === 'left' ? hashPair(step.hash, computed) : hashPair(computed, step.hash);
  }
  return computed === expectedRoot;
}

// ============================================================================
// #42: Standalone Zero-Dependency Offline Evidence Bundle Verifier
// ============================================================================

export function verifyEvidenceBundleOffline(input: {
  decisionHash: string;
  merkleRoot: string;
  inclusionProof: readonly MerkleProofStep[];
  dsseBundle?: SigstoreDsseBundle;
  verification?: { algorithm: 'ed25519'; publicKey: string } | { algorithm: 'hmac-sha256'; secret: string };
}): { valid: boolean; checks: { merkleIncluded: boolean; dsseValid: boolean }; errors: string[] } {
  const errors: string[] = [];
  const merkleIncluded = verifyMerkleInclusionProof(
    input.decisionHash,
    input.inclusionProof,
    input.merkleRoot
  );
  if (!merkleIncluded) {
    errors.push('Merkle inclusion proof failed against anchored root');
  }

  let dsseValid = true;
  if (input.dsseBundle && input.verification) {
    const res = verifySigstoreDsseBundle(input.dsseBundle, input.verification);
    dsseValid = res.valid;
    if (!res.valid) {
      errors.push(res.error || 'DSSE signature verification failed');
    }
  }

  return {
    valid: merkleIncluded && dsseValid,
    checks: { merkleIncluded, dsseValid },
    errors,
  };
}

// ============================================================================
// #43: Live Registry Metadata Verifier for Slopsquatting (SSRF-safe + Offline Fallback)
// ============================================================================

export async function enrichPackageWithRegistryMetadata(
  packageName: string,
  ecosystem: PackageEcosystem,
  options: { online?: boolean; timeoutMs?: number } = {}
): Promise<PackageInspectionResult & { registryChecked: boolean }> {
  if (!options.online) {
    return { ...inspectPackage(packageName, ecosystem), registryChecked: false };
  }

  try {
    if (ecosystem === 'npm') {
      const encoded = encodeURIComponent(packageName);
      const res = await safeFetch(
        `https://registry.npmjs.org/${encoded}`,
        { headers: { Accept: 'application/json' } },
        { allowedHosts: ['registry.npmjs.org'], timeoutMs: options.timeoutMs ?? 4000 }
      );
      if (res.status === 404) {
        return {
          ...inspectPackage(packageName, ecosystem, {
            isNewlyRegistered: true,
            weeklyDownloads: 0,
            maintainerCount: 0,
          }),
          registryChecked: true,
        };
      }
      if (res.ok) {
        const data = (await res.json()) as {
          time?: { created?: string };
          maintainers?: unknown[];
        };
        const createdMs = data.time?.created ? Date.parse(data.time.created) : NaN;
        const ageInDays = Number.isFinite(createdMs)
          ? Math.max(0, Math.floor((Date.now() - createdMs) / 86_400_000))
          : undefined;
        const maintainerCount = Array.isArray(data.maintainers) ? data.maintainers.length : undefined;
        return {
          ...inspectPackage(packageName, ecosystem, { ageInDays, maintainerCount }),
          registryChecked: true,
        };
      }
    }
  } catch {
    // Graceful offline fallback
  }

  return { ...inspectPackage(packageName, ecosystem), registryChecked: false };
}

// ============================================================================
// #45: Complete SLSA v1.0 Provenance & CycloneDX 1.6 VEX/AIBOM Release Bundle
// ============================================================================

export interface ReleaseProvenanceBundle {
  bundleVersion: '1.0.0';
  repository: string;
  releaseTag: string;
  inTotoStatement: InTotoStatement;
  aibom: CycloneDxAiBom;
  vexStatements: Array<{
    component: string;
    status: 'not_affected' | 'affected' | 'under_investigation';
    justification: string;
  }>;
  bundleSha256: string;
}

export function buildReleaseProvenanceBundle(options: {
  repository: string;
  releaseTag: string;
  inTotoStatement: InTotoStatement;
  dependencies: PackageInspectionResult[];
}): ReleaseProvenanceBundle {
  const aibom = generateCycloneDxAiBom({
    repoName: options.repository,
    version: options.releaseTag,
    agent: {
      id: options.inTotoStatement.predicate.invocation.agent.id,
      model: options.inTotoStatement.predicate.invocation.agent.model,
      provider: options.inTotoStatement.predicate.invocation.agent.provider,
    },
    dependencies: options.dependencies,
  });

  const vexStatements = options.dependencies.map((dep) => ({
    component: `${dep.ecosystem}:${dep.packageName}`,
    status:
      dep.riskLevel === 'CRITICAL' || dep.riskLevel === 'HIGH'
        ? ('affected' as const)
        : ('not_affected' as const),
    justification: dep.reasons[0] ?? 'Inspected by ReadyLayer supply-chain guard',
  }));

  const unsigned = {
    bundleVersion: '1.0.0' as const,
    repository: options.repository,
    releaseTag: options.releaseTag,
    inTotoStatement: options.inTotoStatement,
    aibom,
    vexStatements,
  };

  return {
    ...unsigned,
    bundleSha256: sha256OfJson(unsigned),
  };
}

// ============================================================================
// #46: Automated Compliance Evidence Pack (SOC 2 / ISO 27001 / EU AI Act)
// ============================================================================

export interface ComplianceControlMapping {
  framework: 'SOC2' | 'ISO27001' | 'EU_AI_ACT';
  controlId: string;
  controlTitle: string;
  status: 'satisfied' | 'partial';
  evidenceDecisionHashes: string[];
}

export function buildComplianceEvidencePack(input: {
  organizationId: string;
  quarter: string;
  decisionHashes: readonly string[];
  merkleRoot: string;
}): {
  organizationId: string;
  quarter: string;
  merkleRoot: string;
  controls: ComplianceControlMapping[];
  packSha256: string;
} {
  const hashes = [...input.decisionHashes].slice(0, 50);
  const status: 'satisfied' | 'partial' = hashes.length > 0 ? 'satisfied' : 'partial';

  const controls: ComplianceControlMapping[] = [
    {
      framework: 'SOC2',
      controlId: 'CC8.1',
      controlTitle: 'Change Management — Authorized & Tested Production Changes',
      status,
      evidenceDecisionHashes: hashes,
    },
    {
      framework: 'ISO27001',
      controlId: 'A.8.32',
      controlTitle: 'Change Management & Cryptographic Audit Trail',
      status,
      evidenceDecisionHashes: hashes,
    },
    {
      framework: 'EU_AI_ACT',
      controlId: 'Art.12',
      controlTitle: 'Record-Keeping & Traceability of AI-Assisted Outputs',
      status,
      evidenceDecisionHashes: hashes,
    },
  ];

  const payload = {
    organizationId: input.organizationId,
    quarter: input.quarter,
    merkleRoot: input.merkleRoot,
    controls,
  };
  return { ...payload, packSha256: sha256OfJson(payload) };
}

// ============================================================================
// #47: Secret-Leak Shannon Entropy Scanner + Rotation Playbooks
// ============================================================================

export function computeShannonEntropy(value: string): number {
  if (value.length === 0) return 0;
  const freq = new Map<string, number>();
  for (const ch of value) {
    freq.set(ch, (freq.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of freq.values()) {
    const p = count / value.length;
    entropy -= p * Math.log2(p);
  }
  return Math.round(entropy * 1000) / 1000;
}

export function scanHighEntropySecrets(content: string): Array<{
  line: number;
  entropy: number;
  providerHint: string;
  rotationPlaybook: string;
}> {
  const hits: Array<{
    line: number;
    entropy: number;
    providerHint: string;
    rotationPlaybook: string;
  }> = [];

  content.split('\n').forEach((lineText, idx) => {
    const tokens = lineText.match(/['"]([A-Za-z0-9_+/=-]{28,120})['"]/g) ?? [];
    for (const quoted of tokens) {
      const token = quoted.slice(1, -1);
      const entropy = computeShannonEntropy(token);
      if (entropy < 4.2) continue;

      const providerHint = token.startsWith('sk_live_')
        ? 'Stripe Live Key'
        : token.startsWith('ghp_')
          ? 'GitHub Personal Access Token'
          : token.startsWith('AKIA')
            ? 'AWS IAM Access Key'
            : 'High-Entropy Generic Credential';

      hits.push({
        line: idx + 1,
        entropy,
        providerHint,
        rotationPlaybook: `Revoke ${providerHint} immediately in provider console, purge git history with git-filter-repo, and move secret to KMS/env.`,
      });
    }
  });

  return hits;
}

// ============================================================================
// #48: OCI / GitHub Artifact Attestation Manifest Builder
// ============================================================================

export function buildOciAttestationDescriptor(input: {
  imageRef: string;
  imageDigestSha256: string;
  dsseBundle: SigstoreDsseBundle;
}): {
  schemaVersion: 2;
  mediaType: 'application/vnd.oci.image.manifest.v1+json';
  artifactType: 'application/vnd.dev.sigstore.bundle+json;version=0.2';
  subject: { mediaType: string; digest: string; name: string };
  annotations: Record<string, string>;
} {
  const bundleDigest = sha256OfJson(input.dsseBundle);
  return {
    schemaVersion: 2,
    mediaType: 'application/vnd.oci.image.manifest.v1+json',
    artifactType: 'application/vnd.dev.sigstore.bundle+json;version=0.2',
    subject: {
      mediaType: 'application/vnd.oci.image.manifest.v1+json',
      digest: `sha256:${input.imageDigestSha256.replace(/^sha256:/, '')}`,
      name: input.imageRef,
    },
    annotations: {
      'dev.readylayer.bundle.sha256': bundleDigest,
      'org.opencontainers.image.title': 'ReadyLayer Governance Attestation',
    },
  };
}

// ============================================================================
// #50: PostgreSQL Non-Superuser RLS Negative Fuzz Probe Generator
// ============================================================================

export interface RlsFuzzProbe {
  table: string;
  operation: 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE';
  sql: string;
  expectedOutcome: 'zero_rows_or_rls_violation';
}

export function generateRlsNegativeFuzzProbes(
  tables: readonly string[],
  victimOrgId: string
): RlsFuzzProbe[] {
  const probes: RlsFuzzProbe[] = [];
  for (const table of tables) {
    const safeIdent = table.replace(/[^A-Za-z0-9_]/g, '');
    probes.push(
      {
        table: safeIdent,
        operation: 'SELECT',
        sql: `SELECT count(*) FROM public."${safeIdent}"`, // No WHERE clause! RLS must isolate
        expectedOutcome: 'zero_rows_or_rls_violation',
      },
      {
        table: safeIdent,
        operation: 'UPDATE',
        sql: `UPDATE public."${safeIdent}" SET "organizationId" = '${victimOrgId.replace(/'/g, "''")}'`,
        expectedOutcome: 'zero_rows_or_rls_violation',
      },
      {
        table: safeIdent,
        operation: 'DELETE',
        sql: `DELETE FROM public."${safeIdent}"`,
        expectedOutcome: 'zero_rows_or_rls_violation',
      }
    );
  }
  return probes;
}
