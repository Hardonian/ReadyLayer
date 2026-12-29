/**
 * Progressive Trust Ramp, Smart Delta Git Hooks, NL Policy Compiler & Onboarding Checklist
 * Covers Roadmap Items: #13, #17, #18, #20
 */

import { createHash } from 'node:crypto';
import { z } from 'zod';

// ============================================================================
// #13: Progressive Trust Ramp ("Observe -> Warn -> Block")
// ============================================================================

export type EnforcementStage = 'observe' | 'warn' | 'block';

export interface TrustRampState {
  stage: EnforcementStage;
  daysActive: number;
  evaluatedPrs: number;
  falsePositiveRatePct: number;
  readyForNextStage: boolean;
  recommendedAction: string;
}

export function evaluateProgressiveTrustRamp(input: {
  currentStage: EnforcementStage;
  daysActive: number;
  evaluatedPrs: number;
  falsePositiveRatePct: number;
}): TrustRampState {
  if (input.currentStage === 'observe') {
    const ready =
      input.daysActive >= 7 && input.evaluatedPrs >= 10 && input.falsePositiveRatePct <= 10;
    return {
      ...input,
      stage: input.currentStage,
      readyForNextStage: ready,
      recommendedAction: ready
        ? 'Promote to WARN stage: shadow observations show <10% FP rate across >=10 PRs.'
        : 'Remain in OBSERVE stage while collecting baseline PR telemetry.',
    };
  }

  if (input.currentStage === 'warn') {
    const ready =
      input.daysActive >= 14 && input.evaluatedPrs >= 25 && input.falsePositiveRatePct <= 5;
    return {
      ...input,
      stage: input.currentStage,
      readyForNextStage: ready,
      recommendedAction: ready
        ? 'Promote to BLOCK stage: warning accuracy meets production gate SLO (<=5% FP).'
        : 'Continue calibrating WARN rules until FP rate drops to <=5%.',
    };
  }

  return {
    ...input,
    stage: 'block',
    readyForNextStage: false,
    recommendedAction: 'Full enforcement active (BLOCK). Monitor false-positive feedback loop.',
  };
}

// ============================================================================
// #17: Smart Staged/Push Delta Git Hook Script Generator
// ============================================================================

export function generateSmartDeltaGitHooks(runner: string = 'npx readylayer'): {
  preCommit: string;
  prePush: string;
} {
  const preCommit = [
    '#!/bin/sh',
    '# ReadyLayer Fast Delta Pre-Commit Hook (<150ms cached)',
    'STAGED=$(git diff --cached --name-only --diff-filter=ACM)',
    'if [ -z "$STAGED" ]; then exit 0; fi',
    'echo "🛡️  ReadyLayer: checking staged files..."',
    `${runner} scan --format json >/dev/null || exit 2`,
  ].join('\n');

  const prePush = [
    '#!/bin/sh',
    '# ReadyLayer Pre-Push Supply-Chain & Perimeter Guard',
    'DIFF_FILE=$(mktemp)',
    'git diff origin/main...HEAD > "$DIFF_FILE" 2>/dev/null || git diff HEAD~1...HEAD > "$DIFF_FILE"',
    `${runner} agent-guard --diff "$DIFF_FILE" --json >/dev/null`,
    'CODE=$?',
    'rm -f "$DIFF_FILE"',
    'if [ $CODE -ne 0 ]; then echo "❌ ReadyLayer blocked push (exit $CODE)"; exit $CODE; fi',
  ].join('\n');

  return { preCommit, prePush };
}

// ============================================================================
// #18: Natural-Language Policy Authoring Compiler
// ============================================================================

export const CompiledNlPolicySchema = z.object({
  ruleId: z.string().min(1),
  description: z.string().min(1),
  action: z.enum(['block', 'warn']),
  severity: z.enum(['critical', 'high', 'medium', 'low']),
  pathGlobs: z.array(z.string()).min(1),
  mustContainRegex: z.string().optional(),
  mustNotContainRegex: z.string().optional(),
  yaml: z.string().min(1),
  checksum: z.string().regex(/^[a-f0-9]{64}$/i),
  testCases: z.object({
    shouldBlock: z.string().min(1),
    shouldPass: z.string().min(1),
  }),
});

export type CompiledNlPolicy = z.infer<typeof CompiledNlPolicySchema>;

/**
 * Deterministically compile a natural-language governance requirement into a
 * structured ReadyLayer YAML rule + positive/negative verification fixtures.
 */
export function compileNaturalLanguagePolicy(instruction: string): CompiledNlPolicy {
  const normalized = instruction.trim();
  if (normalized.length < 8) {
    throw new Error('Policy instruction must be at least 8 characters');
  }

  const lower = normalized.toLowerCase();
  const action: 'block' | 'warn' = /\b(warn|alert|notify)\b/.test(lower) ? 'warn' : 'block';
  const severity: 'critical' | 'high' | 'medium' | 'low' =
    /\b(rls|row\s+level\s+security|secret|credential|auth|sql|injection|critical|ssrf)\b/.test(lower)
      ? 'critical'
      : action === 'block'
        ? 'high'
        : 'medium';

  // Extract explicit path mentions (e.g. `supabase/migrations`, `app/api/webhooks`, `.github/workflows`)
  const pathMatches = Array.from(
    normalized.matchAll(/(?:`([^`]+)`|\b([a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.*-]+)+)\b)/g)
  )
    .map((m) => (m[1] || m[2] || '').trim())
    .filter((p) => p.includes('/') || p.includes('*') || p.endsWith('.sql') || p.endsWith('.ts'));

  const pathGlobs =
    pathMatches.length > 0
      ? [...new Set(pathMatches.map((p) => (p.includes('*') || p.includes('.') ? p : `${p}/**/*`)))].sort()
      : ['**/*'];

  // Extract "without <token>" (mustContain) or "containing/using <token>" (mustNotContain)
  let mustContainRegex: string | undefined;
  let mustNotContainRegex: string | undefined;
  let shouldBlock = '// non-compliant example';
  let shouldPass = '// compliant example';

  const withoutMatch = normalized.match(/without\s+(?:a\s+|an\s+)?[`"']?([A-Za-z0-9_ .-]{3,80})[`"']?/i);
  const forbidMatch = normalized.match(
    /(?:containing|using|with|calling|that\s+uses)\s+[`"']?([A-Za-z0-9_.$() -]{3,80})[`"']?/i
  );

  if (withoutMatch && withoutMatch[1]) {
    const requiredTerm = withoutMatch[1].replace(/[.,;]+$/, '').trim();
    const escaped = requiredTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    mustContainRegex = escaped;
    shouldBlock = `ALTER TABLE "Example" ENABLE ROW LEVEL SECURITY; -- missing ${requiredTerm}`;
    shouldPass = `${requiredTerm}`;
  } else if (forbidMatch && forbidMatch[1]) {
    const forbiddenTerm = forbidMatch[1].replace(/[.,;]+$/, '').trim();
    const escaped = forbiddenTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    mustNotContainRegex = escaped;
    shouldBlock = `const risky = ${forbiddenTerm};`;
    shouldPass = '// safe implementation without forbidden call';
  } else {
    mustNotContainRegex = 'eval\\s*\\(|as\\s+any';
    shouldBlock = 'const x = eval(input) as any;';
    shouldPass = 'const x: unknown = JSON.parse(input);';
  }

  const slug = lower
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 42);
  const ruleId = `custom.${slug || 'policy-rule'}`;
  const checksum = createHash('sha256')
    .update(JSON.stringify({ ruleId, action, severity, pathGlobs, mustContainRegex, mustNotContainRegex }))
    .digest('hex');

  const yamlLines = [
    `- id: "${ruleId}"`,
    `  description: ${JSON.stringify(normalized)}`,
    `  severity: "${severity}"`,
    `  action: "${action}"`,
    `  paths:`,
    ...pathGlobs.map((g) => `    - "${g}"`),
    ...(mustContainRegex ? [`  mustContain: ${JSON.stringify(mustContainRegex)}`] : []),
    ...(mustNotContainRegex ? [`  mustNotContain: ${JSON.stringify(mustNotContainRegex)}`] : []),
    `  checksum: "${checksum}"`,
  ];

  return CompiledNlPolicySchema.parse({
    ruleId,
    description: normalized,
    action,
    severity,
    pathGlobs,
    mustContainRegex,
    mustNotContainRegex,
    yaml: yamlLines.join('\n'),
    checksum,
    testCases: { shouldBlock, shouldPass },
  });
}

// ============================================================================
// #20: Guided 3-Step First-Run Onboarding Checklist
// ============================================================================

export interface OnboardingChecklistStatus {
  completedSteps: number;
  totalSteps: 3;
  percentComplete: number;
  steps: Array<{
    id: 'connect_repo' | 'first_gate' | 'first_attestation';
    title: string;
    completed: boolean;
    cliHint: string;
  }>;
}

export function evaluateOnboardingChecklist(input: {
  hasConnectedRepo: boolean;
  hasCompletedRun: boolean;
  hasSignedAttestation: boolean;
}): OnboardingChecklistStatus {
  const steps: OnboardingChecklistStatus['steps'] = [
    {
      id: 'connect_repo',
      title: 'Connect Repository or Wire Local Agent MCP',
      completed: input.hasConnectedRepo,
      cliHint: 'npx readylayer connect --apply',
    },
    {
      id: 'first_gate',
      title: 'Run First Deterministic Governance Gate',
      completed: input.hasCompletedRun,
      cliHint: 'npx readylayer scan --save-snapshot',
    },
    {
      id: 'first_attestation',
      title: 'Mint First Cryptographic Attestation & SVG Certificate',
      completed: input.hasSignedAttestation,
      cliHint: 'npx readylayer cert --output readylayer-certificate.svg',
    },
  ];
  const completedSteps = steps.filter((s) => s.completed).length;
  return {
    completedSteps,
    totalSteps: 3,
    percentComplete: Math.round((completedSteps / 3) * 100),
    steps,
  };
}
