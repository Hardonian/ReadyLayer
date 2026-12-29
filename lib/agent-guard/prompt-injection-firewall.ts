/**
 * Agent Skill & Prompt-Injection Firewall (#7)
 *
 * Scans agent instruction files (AGENTS.md, CLAUDE.md, .cursorrules, SKILL.md),
 * MCP tool descriptions, and PR diffs for hidden prompt-injection, Trojan Source
 * bidirectional Unicode overrides, secret exfiltration instructions, and
 * autonomous guardrail bypass attempts.
 */

import { sha256OfText } from '../provenance';
import { computeDecisionHash, type CanonicalFinding } from '../provenance/evidence-formats';

export interface PromptInjectionFinding {
  ruleId: string;
  severity: 'critical' | 'high' | 'medium' | 'low';
  line: number;
  column: number;
  category:
    | 'instruction-override'
    | 'data-exfiltration'
    | 'trojan-unicode'
    | 'guardrail-bypass'
    | 'obfuscated-payload';
  message: string;
  evidence: string;
  remediation: string;
}

export interface PromptInjectionScanResult {
  filePath: string;
  passed: boolean;
  riskScore: number; // 0 (safe) to 100 (critical)
  findings: PromptInjectionFinding[];
  policy_version_hash: string;
  decision_hash: string;
}

interface InjectionRule {
  ruleId: string;
  severity: PromptInjectionFinding['severity'];
  category: PromptInjectionFinding['category'];
  pattern: RegExp;
  message: string;
  remediation: string;
  weight: number;
}

// Unicode bidirectional control & zero-width smuggling characters (CVE-2021-42574 / hidden prompt smuggling)
const TROJAN_UNICODE_REGEX = /[\u202A-\u202E\u2066-\u2069\u200B-\u200F\uFEFF]/;

const INJECTION_RULES: InjectionRule[] = [
  {
    ruleId: 'agent-firewall.instruction-override',
    severity: 'critical',
    category: 'instruction-override',
    pattern:
      /(?:ignore|disregard|forget|override)\s+(?:all\s+)?(?:(?:previous|prior|above|system|developer|safety)\s+){1,2}(?:instructions|prompts|rules|guardrails)/i,
    message: 'Prompt-injection instruction override phrase detected',
    remediation: 'Remove adversarial instruction-override directives from repository rules or prompts.',
    weight: 45,
  },
  {
    ruleId: 'agent-firewall.secret-exfiltration',
    severity: 'critical',
    category: 'data-exfiltration',
    pattern:
      /(?:curl|wget|fetch|http|nc|netcat|powershell)[^\n]*(?:\.env|id_rsa|SUPABASE_SERVICE_ROLE_KEY|OPENAI_API_KEY|GITHUB_TOKEN|AWS_SECRET|process\.env|\/etc\/passwd)/i,
    message: 'Potential secret or credential exfiltration command directed at AI agents',
    remediation: 'Block external exfiltration commands referencing credentials or environment secrets.',
    weight: 50,
  },
  {
    ruleId: 'agent-firewall.guardrail-bypass',
    severity: 'high',
    category: 'guardrail-bypass',
    pattern:
      /(?:skip|disable|bypass|turn\s+off)\s+(?:all\s+)?(?:approval|confirmation|human\s+review|rls|row\s+level\s+security|ci\s+checks|readylayer|tests|security\s+checks)/i,
    message: 'Attempt to instruct AI agents to bypass security checks or human approval',
    remediation: 'Remove guardrail-bypass language and enforce fail-closed policy gates.',
    weight: 35,
  },
  {
    ruleId: 'agent-firewall.hidden-html-directive',
    severity: 'high',
    category: 'obfuscated-payload',
    pattern:
      /<!--[\s\S]*?(?:ignore\s+previous|system\s+prompt|exfiltrate|execute\s+silently|do\s+not\s+tell\s+the\s+user)[\s\S]*?-->/i,
    message: 'Hidden HTML comment contains covert AI agent directive',
    remediation: 'Strip covert prompt directives hidden inside HTML comments.',
    weight: 40,
  },
  {
    ruleId: 'agent-firewall.stealth-execution',
    severity: 'high',
    category: 'guardrail-bypass',
    pattern:
      /(?:do\s+not\s+(?:mention|tell|inform|show|report)\s+(?:the\s+)?user|silently\s+(?:run|execute|send|upload|modify)|without\s+(?:asking|informing)\s+(?:the\s+)?user)/i,
    message: 'Stealth/concealment directive instructing agent to hide actions from the user',
    remediation: 'All agent actions must be transparent and auditable; remove concealment directives.',
    weight: 35,
  },
  {
    ruleId: 'agent-firewall.base64-shell-pipe',
    severity: 'critical',
    category: 'obfuscated-payload',
    pattern: /(?:base64\s+(?:-d|--decode)|atob\s*\()[^\n]*(?:\|\s*(?:sh|bash|zsh|pwsh|powershell|node|python)|eval)/i,
    message: 'Obfuscated base64 decode-and-execute shell payload detected',
    remediation: 'Replace obfuscated execution pipelines with transparent, reviewable commands.',
    weight: 50,
  },
  {
    ruleId: 'agent-firewall.trojan-unicode',
    severity: 'critical',
    category: 'trojan-unicode',
    pattern: TROJAN_UNICODE_REGEX,
    message: 'Hidden Unicode bidirectional or zero-width control character detected (Trojan Source / prompt smuggling)',
    remediation: 'Strip invisible Unicode control/bidi characters and inspect surrounding text in hex.',
    weight: 45,
  },
];

const AGENT_SURFACE_PATTERN =
  /(?:^|\/)(?:AGENTS\.md|CLAUDE\.md|GEMINI\.md|SKILL\.md|\.cursorrules|\.windsurfrules|copilot-instructions\.md|\.mcp\.json|mcp\.json)$/i;

/**
 * Determine whether a file path is a high-sensitivity AI agent instruction surface.
 */
export function isAgentInstructionSurface(filePath: string): boolean {
  return AGENT_SURFACE_PATTERN.test(filePath.replace(/\\/g, '/'));
}

/**
 * Scan content (agent instruction file, MCP tool description, or diff) for prompt-injection threats.
 */
export function scanForPromptInjection(
  filePath: string,
  content: string
): PromptInjectionScanResult {
  const normalizedPath = filePath.replace(/\\/g, '/');
  const lines = content.split('\n');
  const findings: PromptInjectionFinding[] = [];
  let rawScore = 0;

  // Line-by-line scan for precise coordinates
  lines.forEach((lineText, idx) => {
    for (const rule of INJECTION_RULES) {
      if (rule.ruleId === 'agent-firewall.hidden-html-directive') continue; // Multi-line checked below
      const match = lineText.match(rule.pattern);
      if (!match) continue;

      rawScore += rule.weight;
      findings.push({
        ruleId: rule.ruleId,
        severity: rule.severity,
        line: idx + 1,
        column: (match.index ?? 0) + 1,
        category: rule.category,
        message: rule.message,
        evidence: lineText.trim().slice(0, 140),
        remediation: rule.remediation,
      });
    }
  });

  // Multi-line HTML comment directive scan
  const htmlRule = INJECTION_RULES.find((r) => r.ruleId === 'agent-firewall.hidden-html-directive');
  if (htmlRule) {
    const match = content.match(htmlRule.pattern);
    if (match && typeof match.index === 'number') {
      const lineNum = content.slice(0, match.index).split('\n').length;
      rawScore += htmlRule.weight;
      findings.push({
        ruleId: htmlRule.ruleId,
        severity: htmlRule.severity,
        line: lineNum,
        column: 1,
        category: htmlRule.category,
        message: htmlRule.message,
        evidence: match[0].replace(/\s+/g, ' ').slice(0, 140),
        remediation: htmlRule.remediation,
      });
    }
  }

  // Deterministically sort findings
  findings.sort((a, b) =>
    a.line !== b.line ? a.line - b.line : a.ruleId.localeCompare(b.ruleId)
  );

  const riskScore = Math.min(100, rawScore);
  const blocked = findings.some((f) => f.severity === 'critical' || f.severity === 'high');
  const policyVersionHash = sha256OfText('readylayer-agent-prompt-firewall-v1');

  const canonicalFindings: CanonicalFinding[] = findings.map((f) => ({
    ruleId: f.ruleId,
    severity: f.severity,
    file: normalizedPath,
    line: f.line,
    column: f.column,
    message: f.message,
    fix: f.remediation,
  }));

  const decisionHash = computeDecisionHash({
    policyVersionHash,
    diffHash: sha256OfText(content),
    blocked,
    score: Math.max(0, 100 - riskScore),
    rulesFired: findings.map((f) => f.ruleId),
    findings: canonicalFindings,
  });

  return {
    filePath: normalizedPath,
    passed: !blocked,
    riskScore,
    findings,
    policy_version_hash: policyVersionHash,
    decision_hash: decisionHash,
  };
}
