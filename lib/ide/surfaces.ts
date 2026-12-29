/**
 * IDE, LSP Client Manifests, JetBrains Gutters, Status Bar Readiness Meter,
 * Local PR Preview, DevContainer/Nix Flake, and PR Browser Overlay
 * Covers Roadmap Items: #62, #63, #65, #66, #67, #68, #69, #70
 */

import { classifyFileRisk, evaluateAgentBlastRadius, type BlastRadiusTier } from '../agent-guard/blast-radius';
import { formatStickyPrSummaryComment } from '../integrations/pr-comment-formatter';
import { computeDecisionHash, type CanonicalFinding } from '../provenance/evidence-formats';
import { sha256OfText } from '../provenance';

// ============================================================================
// #62: VS Code / OpenVSX Extension Manifest Generator
// ============================================================================

export function generateVsCodeExtensionManifest(): Record<string, unknown> {
  return {
    name: 'readylayer-governance',
    displayName: 'ReadyLayer AI Code Governance',
    publisher: 'readylayer',
    version: '1.0.0',
    engines: { vscode: '^1.90.0' },
    categories: ['Linters', 'Programming Languages', 'Other'],
    activationEvents: ['onStartupFinished'],
    contributes: {
      commands: [
        { command: 'readylayer.scanWorkspace', title: 'ReadyLayer: Scan Workspace' },
        { command: 'readylayer.applyAutofix', title: 'ReadyLayer: Apply Autofix' },
        { command: 'readylayer.replayDecision', title: 'ReadyLayer: Replay Decision Hash' },
      ],
      configuration: {
        title: 'ReadyLayer',
        properties: {
          'readylayer.lspCommand': {
            type: 'string',
            default: 'npx readylayer lsp',
            description: 'Command used to launch the ReadyLayer LSP daemon.',
          },
          'readylayer.showStatusBarMeter': {
            type: 'boolean',
            default: true,
          },
        },
      },
    },
  };
}

// ============================================================================
// #63: JetBrains Plugin Gutter & Inspection Annotations
// ============================================================================

export interface JetBrainsGutterAnnotation {
  file: string;
  line: number;
  highlightType: 'ERROR' | 'WARNING' | 'WEAK_WARNING';
  tooltip: string;
  blastRadiusTier: BlastRadiusTier;
  quickFixAvailable: boolean;
}

export function buildJetBrainsGutterAnnotations(
  findings: readonly CanonicalFinding[]
): JetBrainsGutterAnnotation[] {
  return findings.map((f) => {
    const risk = classifyFileRisk(f.file);
    return {
      file: f.file,
      line: f.line,
      highlightType:
        f.severity === 'critical' || f.severity === 'high'
          ? 'ERROR'
          : f.severity === 'medium'
            ? 'WARNING'
            : 'WEAK_WARNING',
      tooltip: `[ReadyLayer ${f.ruleId}] ${f.message}`,
      blastRadiusTier: risk.tier,
      quickFixAvailable: Boolean(f.fix),
    };
  });
}

// ============================================================================
// #65: Real-Time Status Bar "Merge Readiness Meter"
// ============================================================================

export function computeStatusBarReadinessMeter(input: {
  score: number;
  blocked: boolean;
  issuesCount: number;
  blastRadiusTier: BlastRadiusTier;
}): { text: string; color: 'green' | 'yellow' | 'red'; tooltip: string } {
  const rounded = Math.round(Math.max(0, Math.min(100, input.score)));
  const status = input.blocked ? 'Blocked' : rounded >= 90 ? 'Safe' : 'Caution';
  const color = input.blocked ? 'red' : rounded >= 90 ? 'green' : 'yellow';
  return {
    text: `Ready: ${rounded}/100 (${status})`,
    color,
    tooltip: `Findings: ${input.issuesCount} | Perimeter: ${input.blastRadiusTier}`,
  };
}

// ============================================================================
// #66: Enriched Inline "Explain This Rule" Hover Card with CWE/OWASP Mapping
// ============================================================================

const RULE_STANDARDS_MAP: Record<string, { cwe: string; owasp: string }> = {
  'security.sql-injection': { cwe: 'CWE-89', owasp: 'A03:2021 Injection' },
  'security.secrets': { cwe: 'CWE-798', owasp: 'A07:2021 Identification & Auth Failures' },
  'founder.type-erosion': { cwe: 'CWE-704', owasp: 'A04:2021 Insecure Design' },
  'supply-chain.slopsquatting': { cwe: 'CWE-1357', owasp: 'OWASP LLM03 Supply Chain' },
  'agent-firewall.instruction-override': { cwe: 'CWE-74', owasp: 'OWASP LLM01 Prompt Injection' },
};

export function formatRuleHoverCardMarkdown(finding: CanonicalFinding): string {
  const std = RULE_STANDARDS_MAP[finding.ruleId];
  const risk = classifyFileRisk(finding.file);
  return [
    `### 🛡️ ReadyLayer: \`${finding.ruleId}\` (\`${finding.severity.toUpperCase()}\`)`,
    finding.message,
    std ? `**Standards:** ${std.cwe} · ${std.owasp}` : '',
    `**Perimeter Tier:** \`${risk.tier}\` — ${risk.reason}`,
    finding.fix ? `**Recommended Fix:** ${finding.fix}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

// ============================================================================
// #67: Local Dry-Run PR Preview (`readylayer pr preview`)
// ============================================================================

export function runLocalPrPreview(input: {
  repository: string;
  prNumber?: number;
  commitSha?: string;
  touchedFiles: readonly string[];
  findings: readonly CanonicalFinding[];
  policySource?: string;
}): {
  checkConclusion: 'success' | 'failure' | 'action_required';
  exitCode: 0 | 2;
  score: number;
  decisionHash: string;
  policyVersionHash: string;
  stickyCommentMarkdown: string;
} {
  const blast = evaluateAgentBlastRadius(input.touchedFiles);
  const critical = input.findings.filter((f) => f.severity === 'critical').length;
  const high = input.findings.filter((f) => f.severity === 'high').length;
  const medium = input.findings.filter((f) => f.severity === 'medium').length;
  const low = input.findings.filter((f) => f.severity === 'low').length;

  const blocked = critical > 0 || high > 0 || blast.blockedAutonomousMerge;
  const score = Math.max(0, 100 - critical * 20 - high * 10 - medium * 5 - low * 2);
  const verdict = !blocked
    ? 'PASSED'
    : blast.requiresDualCustody && critical === 0 && high === 0
      ? 'NEEDS_DUAL_CUSTODY'
      : 'BLOCKED';
  const checkConclusion =
    verdict === 'PASSED'
      ? 'success'
      : verdict === 'NEEDS_DUAL_CUSTODY'
        ? 'action_required'
        : 'failure';

  const policyVersionHash = sha256OfText(input.policySource ?? 'readylayer-default-static-policy-v1');
  const decisionHash = computeDecisionHash({
    policyVersionHash,
    blocked,
    score,
    rulesFired: input.findings.map((f) => f.ruleId),
    findings: input.findings,
  });

  const stickyCommentMarkdown = formatStickyPrSummaryComment({
    repository: input.repository,
    prNumber: input.prNumber ?? 0,
    commitSha: input.commitSha ?? 'HEAD',
    verdict,
    score,
    blastRadiusTier: blast.highestTier,
    policyVersionHash,
    decisionHash,
    findings: input.findings,
  });

  return {
    checkConclusion,
    exitCode: blocked ? 2 : 0,
    score,
    decisionHash,
    policyVersionHash,
    stickyCommentMarkdown,
  };
}

// ============================================================================
// #68: IDE Prompt-Context Guardrail Widget State
// ============================================================================

export function buildPromptGuardrailWidgetState(input: {
  secretsRedactedCount: number;
  attemptedFiles: readonly string[];
  activeAgent: string;
}): {
  agent: string;
  secretsRedactedCount: number;
  tier0BlockedFiles: string[];
  status: 'safe' | 'guard_engaged';
} {
  const tier0BlockedFiles = input.attemptedFiles
    .filter((f) => classifyFileRisk(f).tier === 'TIER_0_CRITICAL')
    .sort();
  return {
    agent: input.activeAgent,
    secretsRedactedCount: input.secretsRedactedCount,
    tier0BlockedFiles,
    status: input.secretsRedactedCount > 0 || tier0BlockedFiles.length > 0 ? 'guard_engaged' : 'safe',
  };
}

// ============================================================================
// #69: Zero-Setup DevContainer Feature & Nix Flake Generators
// ============================================================================

export function generateDevContainerFeatureJson(): Record<string, unknown> {
  return {
    id: 'readylayer',
    version: '1.0.0',
    name: 'ReadyLayer Governance CLI & LSP',
    description: 'Installs pinned ReadyLayer CLI, MCP guard server, and LSP daemon.',
    options: {
      version: { type: 'string', default: 'latest', description: 'ReadyLayer CLI version' },
    },
    installsAfter: ['ghcr.io/devcontainers/features/node'],
  };
}

export function generateNixFlake(): string {
  return [
    '{',
    '  description = "ReadyLayer reproducible governance environment";',
    '  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";',
    '  outputs = { self, nixpkgs }: {',
    '    devShells.x86_64-linux.default = let pkgs = nixpkgs.legacyPackages.x86_64-linux; in pkgs.mkShell {',
    '      packages = with pkgs; [ nodejs_24 rustc cargo go ];',
    '    };',
    '  };',
    '}',
  ].join('\n');
}

// ============================================================================
// #70: GitHub/GitLab PR Browser Overlay Payload
// ============================================================================

export function buildPrOverlayPayload(input: {
  prUrl: string;
  decisionHash: string;
  touchedFiles: readonly string[];
}): {
  prUrl: string;
  decisionHash: string;
  replayCommand: string;
  fileBadges: Array<{ filePath: string; tier: BlastRadiusTier; requiresDualCustody: boolean }>;
} {
  const blast = evaluateAgentBlastRadius(input.touchedFiles);
  return {
    prUrl: input.prUrl,
    decisionHash: input.decisionHash,
    replayCommand: `readylayer replay ${input.decisionHash.slice(0, 16)}`,
    fileBadges: blast.fileClassifications.map((c) => ({
      filePath: c.filePath,
      tier: c.tier,
      requiresDualCustody: c.requiresDualCustody,
    })),
  };
}
