/**
 * Sigstore / Cosign DSSE Envelope & Keyless OIDC Attestation Support (#41)
 *
 * Wraps ReadyLayer in-toto v1.0 governance statements in standard DSSE
 * (`application/vnd.in-toto+json`) Sigstore bundles with ambient CI OIDC
 * identity claims (GitHub Actions / GitLab CI) and offline Ed25519/HMAC verification.
 */

import {
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  sign as cryptoSign,
  timingSafeEqual,
  verify as cryptoVerify,
} from 'node:crypto';
import { z } from 'zod';
import { stableStringify } from '../provenance';
import type { InTotoStatement } from './attestation';

export const DSSE_PAYLOAD_TYPE = 'application/vnd.in-toto+json';

export const OidcIdentityClaimsSchema = z.object({
  issuer: z.string().url(),
  subject: z.string().min(1),
  repository: z.string().optional(),
  workflowRef: z.string().optional(),
  sha: z.string().optional(),
  runId: z.string().optional(),
  actor: z.string().optional(),
  expiresAt: z.string().optional(),
});

export type OidcIdentityClaims = z.infer<typeof OidcIdentityClaimsSchema>;

export const SigstoreDsseBundleSchema = z.object({
  mediaType: z.literal('application/vnd.dev.sigstore.bundle+json;version=0.2'),
  verificationMaterial: z.object({
    content: z.discriminatedUnion('kind', [
      z.object({
        kind: z.literal('publicKey'),
        keyId: z.string().min(1),
        algorithm: z.enum(['ed25519', 'hmac-sha256']),
      }),
      z.object({
        kind: z.literal('oidcIdentity'),
        keyId: z.string().min(1),
        algorithm: z.enum(['ed25519', 'hmac-sha256']),
        identity: OidcIdentityClaimsSchema,
        rekorLogId: z.string().optional(),
      }),
    ]),
  }),
  dsseEnvelope: z.object({
    payloadType: z.literal(DSSE_PAYLOAD_TYPE),
    payload: z.string().min(1), // base64-encoded canonical in-toto statement
    signatures: z
      .array(
        z.object({
          keyid: z.string().min(1),
          sig: z.string().min(1),
        })
      )
      .min(1),
  }),
});

export type SigstoreDsseBundle = z.infer<typeof SigstoreDsseBundleSchema>;

/**
 * Compute standard DSSE PAE (Pre-Authentication Encoding):
 * `DSSEv1 <len(type)> <type> <len(payload)> <payload>`
 */
export function computeDssePae(payloadType: string, payloadBytes: Buffer): Buffer {
  const typeBytes = Buffer.from(payloadType, 'utf8');
  const prefix = Buffer.from(
    `DSSEv1 ${typeBytes.length} ${payloadType} ${payloadBytes.length} `,
    'utf8'
  );
  return Buffer.concat([prefix, payloadBytes]);
}

/**
 * Extract OIDC identity claims from a JWT (for ambient GitHub Actions / GitLab CI OIDC tokens)
 * without logging or retaining raw bearer tokens.
 */
export function parseOidcJwtClaims(jwtToken: string): OidcIdentityClaims {
  const parts = jwtToken.split('.');
  if (parts.length !== 3 || !parts[1]) {
    throw new Error('Invalid OIDC JWT format');
  }

  const decodedJson = Buffer.from(parts[1], 'base64url').toString('utf8');
  const raw = JSON.parse(decodedJson) as Record<string, unknown>;

  const issuer = typeof raw.iss === 'string' ? raw.iss : '';
  const subject = typeof raw.sub === 'string' ? raw.sub : '';
  const exp = typeof raw.exp === 'number' ? new Date(raw.exp * 1000).toISOString() : undefined;

  return OidcIdentityClaimsSchema.parse({
    issuer,
    subject,
    repository:
      typeof raw.repository === 'string'
        ? raw.repository
        : typeof raw.project_path === 'string'
          ? raw.project_path
          : undefined,
    workflowRef:
      typeof raw.job_workflow_ref === 'string'
        ? raw.job_workflow_ref
        : typeof raw.ci_config_ref_uri === 'string'
          ? raw.ci_config_ref_uri
          : undefined,
    sha: typeof raw.sha === 'string' ? raw.sha : undefined,
    runId: typeof raw.run_id === 'string' ? raw.run_id : undefined,
    actor:
      typeof raw.actor === 'string'
        ? raw.actor
        : typeof raw.user_login === 'string'
          ? raw.user_login
          : undefined,
    expiresAt: exp,
  });
}

/**
 * Detect ambient CI OIDC environment metadata (GitHub Actions / GitLab CI).
 */
export function detectAmbientCiOidcContext(
  env: NodeJS.ProcessEnv = process.env
): OidcIdentityClaims | null {
  if (env.GITHUB_ACTIONS === 'true' && env.GITHUB_REPOSITORY) {
    return OidcIdentityClaimsSchema.parse({
      issuer: 'https://token.actions.githubusercontent.com',
      subject: `repo:${env.GITHUB_REPOSITORY}:ref:${env.GITHUB_REF ?? 'refs/heads/main'}`,
      repository: env.GITHUB_REPOSITORY,
      workflowRef: env.GITHUB_WORKFLOW_REF ?? env.GITHUB_WORKFLOW,
      sha: env.GITHUB_SHA,
      runId: env.GITHUB_RUN_ID,
      actor: env.GITHUB_ACTOR,
    });
  }

  if (env.GITLAB_CI === 'true' && env.CI_PROJECT_PATH) {
    return OidcIdentityClaimsSchema.parse({
      issuer: env.CI_SERVER_URL || 'https://gitlab.com',
      subject: `project_path:${env.CI_PROJECT_PATH}:ref_type:branch:ref:${env.CI_COMMIT_REF_NAME ?? 'main'}`,
      repository: env.CI_PROJECT_PATH,
      sha: env.CI_COMMIT_SHA,
      runId: env.CI_JOB_ID,
      actor: env.GITLAB_USER_LOGIN,
    });
  }

  return null;
}

/**
 * Wrap an in-toto governance statement into a Sigstore-compatible DSSE v0.2 bundle.
 */
export function createSigstoreDsseBundle(options: {
  statement: InTotoStatement;
  signing:
    | { algorithm: 'ed25519'; privateKey: string; keyId?: string }
    | { algorithm: 'hmac-sha256'; secret: string; keyId?: string };
  oidcIdentity?: OidcIdentityClaims | null;
}): SigstoreDsseBundle {
  const canonicalPayload = stableStringify(options.statement);
  const payloadBytes = Buffer.from(canonicalPayload, 'utf8');
  const pae = computeDssePae(DSSE_PAYLOAD_TYPE, payloadBytes);

  let keyId: string;
  let sigBase64: string;

  if (options.signing.algorithm === 'ed25519') {
    keyId = options.signing.keyId || 'readylayer-ed25519-oidc-v1';
    const pem = options.signing.privateKey.replace(/\\n/g, '\n');
    sigBase64 = cryptoSign(null, pae, createPrivateKey(pem)).toString('base64');
  } else {
    if (Buffer.byteLength(options.signing.secret, 'utf8') < 32) {
      throw new Error('DSSE HMAC secret must be at least 32 bytes');
    }
    keyId = options.signing.keyId || 'readylayer-hmac-dsse-v1';
    sigBase64 = createHmac('sha256', options.signing.secret).update(pae).digest('base64');
  }

  const content = options.oidcIdentity
    ? {
        kind: 'oidcIdentity' as const,
        keyId,
        algorithm: options.signing.algorithm,
        identity: options.oidcIdentity,
        rekorLogId: createHash('sha256').update(pae).digest('hex'),
      }
    : {
        kind: 'publicKey' as const,
        keyId,
        algorithm: options.signing.algorithm,
      };

  return SigstoreDsseBundleSchema.parse({
    mediaType: 'application/vnd.dev.sigstore.bundle+json;version=0.2',
    verificationMaterial: { content },
    dsseEnvelope: {
      payloadType: DSSE_PAYLOAD_TYPE,
      payload: payloadBytes.toString('base64'),
      signatures: [{ keyid: keyId, sig: sigBase64 }],
    },
  });
}

export interface DsseVerificationResult {
  valid: boolean;
  keyId?: string;
  algorithm?: 'ed25519' | 'hmac-sha256';
  oidcIdentity?: OidcIdentityClaims;
  statement?: InTotoStatement;
  error?: string;
}

/**
 * Offline zero-network verification of a Sigstore DSSE governance bundle.
 */
export function verifySigstoreDsseBundle(
  bundleInput: unknown,
  verification:
    | { algorithm: 'ed25519'; publicKey: string }
    | { algorithm: 'hmac-sha256'; secret: string },
  expectedIdentity?: { issuer?: string; repository?: string }
): DsseVerificationResult {
  const parsed = SigstoreDsseBundleSchema.safeParse(bundleInput);
  if (!parsed.success) {
    return { valid: false, error: 'Invalid Sigstore DSSE bundle schema' };
  }

  const bundle = parsed.data;
  const material = bundle.verificationMaterial.content;

  if (material.algorithm !== verification.algorithm) {
    return { valid: false, error: `Algorithm mismatch: bundle uses ${material.algorithm}` };
  }

  if (expectedIdentity && material.kind === 'oidcIdentity') {
    if (expectedIdentity.issuer && material.identity.issuer !== expectedIdentity.issuer) {
      return { valid: false, error: 'OIDC issuer mismatch' };
    }
    if (
      expectedIdentity.repository &&
      material.identity.repository !== expectedIdentity.repository
    ) {
      return { valid: false, error: 'OIDC repository mismatch' };
    }
  } else if (expectedIdentity && material.kind !== 'oidcIdentity') {
    return { valid: false, error: 'Expected OIDC identity verification material' };
  }

  const payloadBytes = Buffer.from(bundle.dsseEnvelope.payload, 'base64');
  const pae = computeDssePae(bundle.dsseEnvelope.payloadType, payloadBytes);
  const sigEntry = bundle.dsseEnvelope.signatures[0];
  if (!sigEntry) {
    return { valid: false, error: 'Bundle has no signatures' };
  }

  let signatureValid = false;
  try {
    if (verification.algorithm === 'ed25519') {
      const pem = verification.publicKey.replace(/\\n/g, '\n');
      signatureValid = cryptoVerify(
        null,
        pae,
        createPublicKey(pem),
        Buffer.from(sigEntry.sig, 'base64')
      );
    } else {
      if (Buffer.byteLength(verification.secret, 'utf8') < 32) {
        return { valid: false, error: 'HMAC verification secret must be at least 32 bytes' };
      }
      const expected = createHmac('sha256', verification.secret).update(pae).digest();
      const provided = Buffer.from(sigEntry.sig, 'base64');
      signatureValid =
        expected.length === provided.length && timingSafeEqual(expected, provided);
    }
  } catch {
    return { valid: false, error: 'Cryptographic signature verification error' };
  }

  if (!signatureValid) {
    return { valid: false, error: 'DSSE signature verification failed' };
  }

  try {
    const statement = JSON.parse(payloadBytes.toString('utf8')) as InTotoStatement;
    return {
      valid: true,
      keyId: sigEntry.keyid,
      algorithm: material.algorithm,
      oidcIdentity: material.kind === 'oidcIdentity' ? material.identity : undefined,
      statement,
    };
  } catch {
    return { valid: false, error: 'Failed to decode DSSE payload JSON' };
  }
}
