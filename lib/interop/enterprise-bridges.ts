/**
 * Enterprise Ecosystem & Open Standards Interop Bridges
 * Covers Roadmap Items: #71, #73, #74, #75, #76, #77, #78, #79, #80
 */

import { z } from 'zod';
import { safeFetch } from '../security/ssrf';
import type { StarterPolicyPack } from '../policy/starter-packs';

// ============================================================================
// #71: OPA / Rego & Cedar Portable Policy Expression Adapter
// ============================================================================

export interface PortablePolicyContext {
  criticalCount: number;
  highCount: number;
  coveragePct: number;
  blastRadiusTier: string;
  slopsquattingAlerts: number;
  hasDualCustodyApproval: boolean;
}

/**
 * Deterministically evaluates portable OPA/Rego-style or Cedar-style deny clauses
 * without shelling out or executing arbitrary code.
 */
export function evaluateDeclarativePolicyClauses(
  clauses: readonly string[],
  ctx: PortablePolicyContext
): { allow: boolean; deniedClauses: string[] } {
  const deniedClauses: string[] = [];

  for (const rawClause of clauses) {
    const clause = rawClause.trim();
    let denied = false;

    if (/criticalCount\s*>\s*0/.test(clause) && ctx.criticalCount > 0) denied = true;
    if (/highCount\s*>\s*0/.test(clause) && ctx.highCount > 0) denied = true;
    if (/slopsquattingAlerts\s*>\s*0/.test(clause) && ctx.slopsquattingAlerts > 0) denied = true;

    const covMatch = clause.match(/coveragePct\s*<\s*(\d+)/);
    if (covMatch && ctx.coveragePct < Number.parseInt(covMatch[1], 10)) denied = true;

    if (
      /TIER_0_CRITICAL/.test(clause) &&
      /!hasDualCustodyApproval|hasDualCustodyApproval\s*==\s*false/.test(clause) &&
      ctx.blastRadiusTier === 'TIER_0_CRITICAL' &&
      !ctx.hasDualCustodyApproval
    ) {
      denied = true;
    }

    if (denied) deniedClauses.push(clause);
  }

  return { allow: deniedClauses.length === 0, deniedClauses };
}

// ============================================================================
// #73: OpenTelemetry (OTLP/HTTP JSON) Native Trace & Metric Exporter
// ============================================================================

export interface OtlpSpanInput {
  traceId: string;
  spanId: string;
  name: string;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: Record<string, string | number | boolean>;
}

export function buildOtlpTracePayload(
  serviceName: string,
  spans: readonly OtlpSpanInput[]
): Record<string, unknown> {
  return {
    resourceSpans: [
      {
        resource: {
          attributes: [{ key: 'service.name', value: { stringValue: serviceName } }],
        },
        scopeSpans: [
          {
            scope: { name: 'readylayer.governance', version: '1.0.0' },
            spans: spans.map((s) => ({
              traceId: s.traceId,
              spanId: s.spanId,
              name: s.name,
              kind: 1,
              startTimeUnixNano: s.startTimeUnixNano,
              endTimeUnixNano: s.endTimeUnixNano,
              attributes: Object.entries(s.attributes).map(([key, val]) => ({
                key,
                value:
                  typeof val === 'number'
                    ? { doubleValue: val }
                    : typeof val === 'boolean'
                      ? { boolValue: val }
                      : { stringValue: val },
              })),
            })),
          },
        ],
      },
    ],
  };
}

export async function exportOtlpSpans(
  endpointUrl: string,
  serviceName: string,
  spans: readonly OtlpSpanInput[]
): Promise<{ sent: boolean; status: number }> {
  const payload = buildOtlpTracePayload(serviceName, spans);
  const res = await safeFetch(
    endpointUrl,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    { timeoutMs: 5000, skipDnsLookup: process.env.NODE_ENV === 'test' }
  );
  return { sent: res.ok, status: res.status };
}

// ============================================================================
// #74: OCSF SIEM Security Finding Event Formatter (Splunk / Sentinel / Datadog)
// ============================================================================

export function toOcsfSecurityFindingEvent(input: {
  decisionHash: string;
  repository: string;
  ruleId: string;
  severity: 'critical' | 'high' | 'medium' | 'low';
  message: string;
  actor?: string;
}): Record<string, unknown> {
  const severityId =
    input.severity === 'critical' ? 5 : input.severity === 'high' ? 4 : input.severity === 'medium' ? 3 : 2;
  return {
    class_uid: 2001, // OCSF Security Finding
    category_uid: 2,
    severity_id: severityId,
    time: Date.now(),
    metadata: {
      version: '1.3.0',
      product: { name: 'ReadyLayer', vendor_name: 'ReadyLayer OSS' },
    },
    finding_info: {
      uid: input.decisionHash,
      title: input.ruleId,
      desc: input.message,
    },
    resources: [{ name: input.repository, type: 'git_repository' }],
    actor: input.actor ? { user: { name: input.actor } } : undefined,
  };
}

// ============================================================================
// #75: Azure DevOps, Gitea & Forgejo Webhook Event Normalizers
// ============================================================================

export interface NormalizedVcsPrEvent {
  provider: 'azure-devops' | 'gitea' | 'forgejo';
  action: 'pr.opened' | 'pr.updated' | 'pr.closed';
  repository: string;
  prNumber: number;
  headSha: string;
  title: string;
}

export function normalizeAzureDevOpsWebhook(payload: unknown): NormalizedVcsPrEvent {
  const schema = z.object({
    eventType: z.string(),
    resource: z.object({
      pullRequestId: z.number().int(),
      title: z.string().default(''),
      lastMergeSourceCommit: z.object({ commitId: z.string() }).optional(),
      repository: z.object({ name: z.string(), project: z.object({ name: z.string() }).optional() }),
    }),
  });
  const parsed = schema.parse(payload);
  const action: NormalizedVcsPrEvent['action'] =
    parsed.eventType.includes('created')
      ? 'pr.opened'
      : parsed.eventType.includes('updated')
        ? 'pr.updated'
        : 'pr.closed';
  const project = parsed.resource.repository.project?.name;
  return {
    provider: 'azure-devops',
    action,
    repository: project ? `${project}/${parsed.resource.repository.name}` : parsed.resource.repository.name,
    prNumber: parsed.resource.pullRequestId,
    headSha: parsed.resource.lastMergeSourceCommit?.commitId ?? 'HEAD',
    title: parsed.resource.title,
  };
}

export function normalizeGiteaForgejoWebhook(
  payload: unknown,
  provider: 'gitea' | 'forgejo' = 'gitea'
): NormalizedVcsPrEvent {
  const schema = z.object({
    action: z.string(),
    number: z.number().int(),
    repository: z.object({ full_name: z.string() }),
    pull_request: z.object({
      title: z.string().default(''),
      head: z.object({ sha: z.string() }),
    }),
  });
  const parsed = schema.parse(payload);
  const action: NormalizedVcsPrEvent['action'] =
    parsed.action === 'opened'
      ? 'pr.opened'
      : parsed.action === 'closed'
        ? 'pr.closed'
        : 'pr.updated';
  return {
    provider,
    action,
    repository: parsed.repository.full_name,
    prNumber: parsed.number,
    headSha: parsed.pull_request.head.sha,
    title: parsed.pull_request.title,
  };
}

// ============================================================================
// #76: Linear & Jira Bidirectional Waiver Issue Payload Builder
// ============================================================================

export function buildWaiverTrackerIssue(input: {
  tracker: 'linear' | 'jira';
  projectKey: string;
  waiverId: string;
  ruleId: string;
  repository: string;
  expiresAtIso: string;
  justification: string;
}): Record<string, unknown> {
  const summary = `[ReadyLayer Waiver ${input.waiverId}] Remediate ${input.ruleId} in ${input.repository}`;
  const description = `Temporary governance waiver expires ${input.expiresAtIso}.\nJustification: ${input.justification}`;

  if (input.tracker === 'linear') {
    return {
      teamKey: input.projectKey,
      title: summary,
      description,
      labels: ['readylayer-waiver', 'security-debt'],
      dueDate: input.expiresAtIso.slice(0, 10),
    };
  }

  return {
    fields: {
      project: { key: input.projectKey },
      issuetype: { name: 'Task' },
      summary,
      description,
      labels: ['readylayer-waiver', 'security-debt'],
      duedate: input.expiresAtIso.slice(0, 10),
    },
  };
}

// ============================================================================
// #77: Slack & Microsoft Teams Interactive Dual-Custody Approval Cards
// ============================================================================

export function buildSlackDualCustodyModal(input: {
  prNumber: number;
  repository: string;
  decisionHash: string;
  tier0Files: readonly string[];
}): Record<string, unknown> {
  return {
    type: 'modal',
    callback_id: `readylayer_dual_custody:${input.decisionHash.slice(0, 16)}`,
    title: { type: 'plain_text', text: 'Dual-Custody Approval' },
    submit: { type: 'plain_text', text: 'Approve Merge' },
    close: { type: 'plain_text', text: 'Deny' },
    blocks: [
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `*PR #${input.prNumber}* in \`${input.repository}\` touched Tier-0 files:\n${input.tier0Files.map((f) => `• \`${f}\``).join('\n')}`,
        },
      },
    ],
  };
}

export function buildTeamsAdaptiveApprovalCard(input: {
  prNumber: number;
  repository: string;
  decisionHash: string;
  tier0Files: readonly string[];
}): Record<string, unknown> {
  return {
    type: 'AdaptiveCard',
    version: '1.5',
    body: [
      { type: 'TextBlock', size: 'Medium', weight: 'Bolder', text: `ReadyLayer Dual-Custody: PR #${input.prNumber}` },
      { type: 'TextBlock', text: `Repository: ${input.repository} | Decision: ${input.decisionHash.slice(0, 16)}`, wrap: true },
      { type: 'TextBlock', text: `Tier-0 Files: ${input.tier0Files.join(', ')}`, wrap: true },
    ],
    actions: [
      { type: 'Action.Submit', title: 'Approve (Dual Custody)', data: { action: 'approve', decisionHash: input.decisionHash } },
      { type: 'Action.Submit', title: 'Block PR', data: { action: 'deny', decisionHash: input.decisionHash } },
    ],
  };
}

// ============================================================================
// #78: Enterprise SAML 2.0 / OIDC SSO + SCIM Group-to-RBAC Role Mapper
// ============================================================================

export const ScimUserSchema = z.object({
  id: z.string().min(1),
  userName: z.string().email(),
  active: z.boolean().default(true),
  groups: z.array(z.object({ display: z.string().min(1) })).default([]),
});

export function mapScimGroupsToOrgRole(
  groups: readonly string[],
  mapping: { ownerGroups?: readonly string[]; adminGroups?: readonly string[] } = {}
): 'owner' | 'admin' | 'member' {
  const normalized = new Set(groups.map((g) => g.toLowerCase()));
  const owners = mapping.ownerGroups ?? ['readylayer-owners', 'security-owners'];
  const admins = mapping.adminGroups ?? ['readylayer-admins', 'platform-admins', 'secops'];

  if (owners.some((g) => normalized.has(g.toLowerCase()))) return 'owner';
  if (admins.some((g) => normalized.has(g.toLowerCase()))) return 'admin';
  return 'member';
}

// ============================================================================
// #79: Terraform HCL Policy-as-Code Exporter
// ============================================================================

export function exportPolicyPackToTerraformHcl(pack: StarterPolicyPack): string {
  const resName = pack.id.replace(/[^a-z0-9_]/gi, '_');
  const ruleBlocks = pack.rules
    .map(
      (r) =>
        [
          '  rule {',
          `    id          = ${JSON.stringify(r.id)}`,
          `    severity    = ${JSON.stringify(r.severity)}`,
          `    action      = ${JSON.stringify(r.action)}`,
          `    description = ${JSON.stringify(r.description)}`,
          '  }',
        ].join('\n')
    )
    .join('\n\n');

  return [
    `resource "readylayer_policy_pack" "${resName}" {`,
    `  pack_id     = ${JSON.stringify(pack.id)}`,
    `  version     = ${JSON.stringify(pack.version)}`,
    `  checksum    = ${JSON.stringify(pack.checksum)}`,
    `  name        = ${JSON.stringify(pack.name)}`,
    '',
    ruleBlocks,
    '}',
  ].join('\n');
}

// ============================================================================
// #80: Typed OpenAPI 3.1 Control-Plane Spec Builder
// ============================================================================

export function buildControlPlaneOpenApiSpec(): Record<string, unknown> {
  return {
    openapi: '3.1.0',
    info: {
      title: 'ReadyLayer Governance Control Plane API',
      version: '1.0.0',
    },
    paths: {
      '/api/v1/evaluate/diff': {
        post: { summary: 'Instant deterministic diff governance evaluation + SVG certificate' },
      },
      '/api/v1/evaluate/chaos': {
        post: { summary: 'Run Chaos Guard adversarial red-team self-test' },
      },
      '/api/v1/certificates/badge': {
        get: { summary: 'Render XSS-safe SVG Merge Confidence Certificate badge' },
      },
      '/api/v1/policies/compile-nl': {
        post: { summary: 'Compile natural-language policy instruction to deterministic YAML + fixtures' },
      },
      '/api/v1/trust-center': {
        get: { summary: 'Public ReadyLayer trust center & self-governance status telemetry' },
      },
    },
  };
}
