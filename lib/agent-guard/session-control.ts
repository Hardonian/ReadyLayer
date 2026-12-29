/**
 * Universal Agent Session Control, Swarm Chains, Local LLM Adapter & OAGS v1
 * Covers Roadmap Items: #2, #4, #5, #6, #8, #9, #10
 */

import { createHash, createHmac } from 'node:crypto';
import { z } from 'zod';
import { sha256OfJson, stableStringify } from '../provenance';
import { redactSecrets } from '../secrets/redaction';
import { secureCompare } from '../security/webhook-signature';
import { classifyFileRisk, type BlastRadiusTier } from './blast-radius';
import type { AutofixPatch } from '../autofix';

// ============================================================================
// #2: Agent Identity & Signed Git Trailer Handshake Protocol
// ============================================================================

export const AgentTrailerSchema = z.object({
  agentId: z.string().min(1),
  model: z.string().min(1),
  sessionId: z.string().min(1),
  signature: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
});

export type AgentTrailer = z.infer<typeof AgentTrailerSchema>;

export function signAgentSession(
  agentId: string,
  model: string,
  sessionId: string,
  secret: string
): string {
  return createHmac('sha256', secret)
    .update(`${agentId}|${model}|${sessionId}`, 'utf8')
    .digest('hex');
}

export function formatAgentGitTrailers(trailer: AgentTrailer, signingSecret?: string): string {
  const sig =
    trailer.signature ??
    (signingSecret
      ? signAgentSession(trailer.agentId, trailer.model, trailer.sessionId, signingSecret)
      : undefined);
  const lines = [
    `Co-Authored-By: ${trailer.agentId} <agent@readylayer.dev>`,
    `ReadyLayer-Agent: ${trailer.agentId}`,
    `ReadyLayer-Model: ${trailer.model}`,
    `ReadyLayer-Session: ${trailer.sessionId}`,
  ];
  if (sig) {
    lines.push(`ReadyLayer-Signature: ${sig}`);
  }
  return lines.join('\n');
}

export function parseAgentGitTrailers(commitMessage: string): AgentTrailer | null {
  const agentMatch = commitMessage.match(/^ReadyLayer-Agent:\s*(.+)$/m);
  const modelMatch = commitMessage.match(/^ReadyLayer-Model:\s*(.+)$/m);
  const sessionMatch = commitMessage.match(/^ReadyLayer-Session:\s*(.+)$/m);
  const sigMatch = commitMessage.match(/^ReadyLayer-Signature:\s*([a-f0-9]{64})$/im);

  if (!agentMatch || !sessionMatch) return null;
  return AgentTrailerSchema.parse({
    agentId: agentMatch[1].trim(),
    model: modelMatch?.[1]?.trim() || 'unspecified',
    sessionId: sessionMatch[1].trim(),
    signature: sigMatch?.[1]?.trim(),
  });
}

export function verifyAgentTrailerSignature(trailer: AgentTrailer, secret: string): boolean {
  if (!trailer.signature) return false;
  const expected = signAgentSession(trailer.agentId, trailer.model, trailer.sessionId, secret);
  return secureCompare(trailer.signature, expected);
}

// ============================================================================
// #4: Live Agent Budget & Blast-Radius Circuit Breaker
// ============================================================================

export interface AgentSessionLimits {
  maxTokens: number;
  maxFilesTouched: number;
  maxTier0Touches: number;
  maxToolCalls: number;
}

export interface AgentCircuitBreakerStatus {
  sessionId: string;
  tripped: boolean;
  reason?: string;
  tokensUsed: number;
  filesTouched: number;
  tier0Touches: number;
  toolCalls: number;
}

export class AgentSessionCircuitBreaker {
  private readonly limits: AgentSessionLimits;
  private readonly sessions = new Map<
    string,
    {
      tokensUsed: number;
      files: Set<string>;
      tier0Files: Set<string>;
      toolCalls: number;
      trippedReason?: string;
    }
  >();

  constructor(limits: Partial<AgentSessionLimits> = {}) {
    this.limits = {
      maxTokens: limits.maxTokens ?? 250_000,
      maxFilesTouched: limits.maxFilesTouched ?? 40,
      maxTier0Touches: limits.maxTier0Touches ?? 0,
      maxToolCalls: limits.maxToolCalls ?? 150,
    };
  }

  recordAction(
    sessionId: string,
    event: { tokensDelta?: number; touchedFiles?: readonly string[]; toolCallsDelta?: number }
  ): AgentCircuitBreakerStatus {
    let state = this.sessions.get(sessionId);
    if (!state) {
      state = { tokensUsed: 0, files: new Set(), tier0Files: new Set(), toolCalls: 0 };
      this.sessions.set(sessionId, state);
    }

    state.tokensUsed += Math.max(0, event.tokensDelta ?? 0);
    state.toolCalls += Math.max(0, event.toolCallsDelta ?? 1);

    for (const file of event.touchedFiles ?? []) {
      state.files.add(file);
      if (classifyFileRisk(file).tier === 'TIER_0_CRITICAL') {
        state.tier0Files.add(file);
      }
    }

    if (!state.trippedReason) {
      if (state.tier0Files.size > this.limits.maxTier0Touches) {
        state.trippedReason = `Tier-0 perimeter file touch limit exceeded (${state.tier0Files.size} > ${this.limits.maxTier0Touches})`;
      } else if (state.tokensUsed > this.limits.maxTokens) {
        state.trippedReason = `Session token budget exceeded (${state.tokensUsed} > ${this.limits.maxTokens})`;
      } else if (state.files.size > this.limits.maxFilesTouched) {
        state.trippedReason = `Session file churn limit exceeded (${state.files.size} > ${this.limits.maxFilesTouched})`;
      } else if (state.toolCalls > this.limits.maxToolCalls) {
        state.trippedReason = `Session tool-call limit exceeded (${state.toolCalls} > ${this.limits.maxToolCalls})`;
      }
    }

    return {
      sessionId,
      tripped: Boolean(state.trippedReason),
      reason: state.trippedReason,
      tokensUsed: state.tokensUsed,
      filesTouched: state.files.size,
      tier0Touches: state.tier0Files.size,
      toolCalls: state.toolCalls,
    };
  }
}

// ============================================================================
// #5: Multi-Agent Swarm Handoff Attestation Chain
// ============================================================================

export interface SwarmHandoffLink {
  stepIndex: number;
  agentId: string;
  role: string;
  parentLinkHash: string | null;
  diffSha256: string;
  decisionHash: string;
  linkHash: string;
}

export function createSwarmHandoffChain(
  steps: ReadonlyArray<{
    agentId: string;
    role: string;
    diffContent: string;
    decisionHash: string;
  }>
): SwarmHandoffLink[] {
  const chain: SwarmHandoffLink[] = [];
  let prevHash: string | null = null;

  steps.forEach((step, idx) => {
    const diffSha256 = createHash('sha256').update(step.diffContent, 'utf8').digest('hex');
    const unsigned = {
      stepIndex: idx,
      agentId: step.agentId,
      role: step.role,
      parentLinkHash: prevHash,
      diffSha256,
      decisionHash: step.decisionHash,
    };
    const linkHash = sha256OfJson(unsigned);
    chain.push({ ...unsigned, linkHash });
    prevHash = linkHash;
  });

  return chain;
}

export function verifySwarmHandoffChain(chain: readonly SwarmHandoffLink[]): {
  valid: boolean;
  brokenAtStep?: number;
} {
  let expectedParent: string | null = null;
  for (let i = 0; i < chain.length; i++) {
    const link = chain[i];
    if (link.stepIndex !== i || link.parentLinkHash !== expectedParent) {
      return { valid: false, brokenAtStep: i };
    }
    const { linkHash, ...unsigned } = link;
    if (sha256OfJson(unsigned) !== linkHash) {
      return { valid: false, brokenAtStep: i };
    }
    expectedParent = linkHash;
  }
  return { valid: true };
}

// ============================================================================
// #6: Model-Agnostic Prompt & Tool-Call Transcript Redactor
// ============================================================================

export interface NormalizedTranscriptEntry {
  provider: 'openai' | 'anthropic' | 'gemini' | 'ollama' | 'generic';
  role: 'system' | 'user' | 'assistant' | 'tool';
  toolName?: string;
  redactedContent: string;
  contentSha256: string;
  secretsRedactedCount: number;
}

export function normalizeAndRedactTranscript(
  entries: ReadonlyArray<{
    provider?: NormalizedTranscriptEntry['provider'];
    role: NormalizedTranscriptEntry['role'];
    toolName?: string;
    content: string;
  }>
): NormalizedTranscriptEntry[] {
  return entries.map((entry) => {
    const redacted = redactSecrets(entry.content, { redactEmail: true, logDetections: false });
    return {
      provider: entry.provider ?? 'generic',
      role: entry.role,
      toolName: entry.toolName,
      redactedContent: redacted.redacted,
      contentSha256: createHash('sha256').update(redacted.redacted, 'utf8').digest('hex'),
      secretsRedactedCount: redacted.secretsFound,
    };
  });
}

// ============================================================================
// #8: Local Offline Ollama / vLLM Deterministic Policy Reviewer Adapter
// ============================================================================

export const LocalLlmVerdictSchema = z.object({
  blocked: z.boolean(),
  confidence: z.number().min(0).max(1),
  findings: z.array(
    z.object({
      ruleId: z.string().min(1),
      severity: z.enum(['critical', 'high', 'medium', 'low']),
      line: z.number().int().min(1),
      message: z.string().min(1),
    })
  ),
});

export type LocalLlmVerdict = z.infer<typeof LocalLlmVerdictSchema>;

export function buildLocalLlmPolicyRequest(options: {
  backend: 'ollama' | 'vllm';
  model: string;
  filePath: string;
  code: string;
}): { endpointPath: string; body: Record<string, unknown> } {
  const scrubbed = redactSecrets(options.code, { logDetections: false }).redacted;
  const systemPrompt =
    'You are a deterministic ReadyLayer security reviewer. Output ONLY valid JSON matching {blocked, confidence, findings[]}.';
  const userPrompt = `Inspect ${options.filePath}:\n\`\`\`\n${scrubbed}\n\`\`\``;

  if (options.backend === 'ollama') {
    return {
      endpointPath: '/api/chat',
      body: {
        model: options.model,
        stream: false,
        format: 'json',
        options: { temperature: 0, seed: 42 },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      },
    };
  }

  return {
    endpointPath: '/v1/chat/completions',
    body: {
      model: options.model,
      temperature: 0,
      seed: 42,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    },
  };
}

export function parseLocalLlmVerdict(rawJson: string): LocalLlmVerdict {
  const parsed = JSON.parse(rawJson) as unknown;
  return LocalLlmVerdictSchema.parse(parsed);
}

// ============================================================================
// #9: GitHub Copilot & Review Threads Autofix Bridge
// ============================================================================

export interface GitHubReviewThreadPayload {
  path: string;
  line: number;
  side: 'RIGHT';
  body: string;
}

export function formatGitHubReviewThreads(
  patches: readonly AutofixPatch[]
): GitHubReviewThreadPayload[] {
  return patches.map((patch) => ({
    path: patch.file,
    line: patch.line,
    side: 'RIGHT',
    body: `**ReadyLayer (${patch.ruleId})**\n\n${patch.githubSuggestion}`,
  }));
}

// ============================================================================
// #10: Open Agent Governance Spec (OAGS v1) Portable Verdict Contract
// ============================================================================

export const OagsVerdictSchema = z.object({
  oagsVersion: z.literal('1.0.0'),
  decision: z.enum(['PASS', 'BLOCK', 'DUAL_CUSTODY']),
  score: z.number().min(0).max(100),
  policyVersionHash: z.string().regex(/^[a-f0-9]{64}$/i),
  decisionHash: z.string().regex(/^[a-f0-9]{64}$/i),
  blastRadiusTier: z.enum([
    'TIER_0_CRITICAL',
    'TIER_1_PERSISTENCE',
    'TIER_2_APPLICATION',
    'TIER_3_SAFE',
  ]),
  agent: z
    .object({
      id: z.string().min(1),
      model: z.string().optional(),
      sessionId: z.string().optional(),
    })
    .optional(),
  canonicalDigest: z.string().regex(/^[a-f0-9]{64}$/i),
});

export type OagsVerdict = z.infer<typeof OagsVerdictSchema>;

export function buildOagsVerdict(input: {
  decision: OagsVerdict['decision'];
  score: number;
  policyVersionHash: string;
  decisionHash: string;
  blastRadiusTier: BlastRadiusTier;
  agent?: { id: string; model?: string; sessionId?: string };
}): OagsVerdict {
  const canonicalDigest = createHash('sha256').update(stableStringify(input), 'utf8').digest('hex');
  return OagsVerdictSchema.parse({
    oagsVersion: '1.0.0',
    ...input,
    canonicalDigest,
  });
}
