import * as readline from 'node:readline';
import type { PackageEcosystem } from '../agent-guard/package-slopsquatting';

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
    additionalProperties: boolean;
  };
}

interface StdioLike {
  stdin: NodeJS.ReadableStream;
  stdout: NodeJS.WritableStream;
  stderr: NodeJS.WritableStream;
}

const VALID_ECOSYSTEMS = new Set<PackageEcosystem>(['npm', 'pypi', 'crates', 'go']);

function sendResponse(
  out: NodeJS.WritableStream,
  id: string | number | null | undefined,
  result?: unknown,
  error?: JsonRpcError
): void {
  if (typeof id === 'undefined') {
    return;
  }

  out.write(`${JSON.stringify({ jsonrpc: '2.0', id, ...(error ? { error } : { result }) })}\n`);
}

export function getTools(): ToolDefinition[] {
  return [
    {
      name: 'readylayer.health',
      description: 'Returns ReadyLayer MCP health metadata and active enterprise engine status.',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
    },
    {
      name: 'readylayer.echo',
      description: 'Echoes a provided message for connectivity validation.',
      inputSchema: {
        type: 'object',
        properties: {
          message: { type: 'string' },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'readylayer.preflight_check',
      description:
        'Pre-tool guard hook for AI agents. Evaluates target file paths and diffs against blast-radius containment tiers, package slopsquatting risks, and secret leaks before writing or committing code.',
      inputSchema: {
        type: 'object',
        properties: {
          filePaths: {
            type: 'array',
            items: { type: 'string' },
            description: 'List of files modified or created by the agent',
          },
          diff: {
            type: 'string',
            description: 'Unified diff content representing the agent changes',
          },
        },
        required: ['filePaths'],
        additionalProperties: false,
      },
    },
    {
      name: 'readylayer.post_edit_verify',
      description:
        'Post-edit guard hook for AI agents. Runs deterministic static security analysis, secret detection, blast-radius classification, decision hashing, and returns one-click autofix patches.',
      inputSchema: {
        type: 'object',
        properties: {
          filePath: { type: 'string', description: 'Relative path of the edited file' },
          content: { type: 'string', description: 'Full file content after edit' },
        },
        required: ['filePath', 'content'],
        additionalProperties: false,
      },
    },
    {
      name: 'readylayer.autofix_code',
      description:
        'Generates verified deterministic remediation patches, unified diffs, and GitHub Suggested Changes for findings in a file.',
      inputSchema: {
        type: 'object',
        properties: {
          filePath: { type: 'string', description: 'Relative file path' },
          content: { type: 'string', description: 'Source code content to analyze and autofix' },
        },
        required: ['filePath', 'content'],
        additionalProperties: false,
      },
    },
    {
      name: 'readylayer.scan_package',
      description:
        'Inspects a package dependency for AI hallucination / slopsquatting risks, typosquatting, homoglyphs, and unverified package specifiers across npm, PyPI, crates, and Go.',
      inputSchema: {
        type: 'object',
        properties: {
          packageName: { type: 'string', description: 'Name of the package to verify' },
          ecosystem: {
            type: 'string',
            enum: ['npm', 'pypi', 'crates', 'go'],
            description: 'Target package ecosystem (default: npm)',
          },
          versionSpecifier: { type: 'string', description: 'Optional version/URL specifier' },
          ageInDays: { type: 'number', description: 'Optional package age in days' },
          weeklyDownloads: { type: 'number', description: 'Optional weekly downloads' },
        },
        required: ['packageName'],
        additionalProperties: false,
      },
    },
    {
      name: 'readylayer.check_blast_radius',
      description:
        'Assesses the security blast radius of file modifications (Tier 0 Critical Perimeter to Tier 3 Safe). Detects if autonomous merge is blocked and dual-custody approval is needed.',
      inputSchema: {
        type: 'object',
        properties: {
          filePaths: {
            type: 'array',
            items: { type: 'string' },
            description: 'List of repository file paths to evaluate',
          },
        },
        required: ['filePaths'],
        additionalProperties: false,
      },
    },
    {
      name: 'readylayer.attest_provenance',
      description:
        'Generates a cryptographically signed in-toto v1.0 and SLSA-compliant attestation statement for an AI agent session.',
      inputSchema: {
        type: 'object',
        properties: {
          commitSha: { type: 'string', description: 'Commit SHA or working tree identifier' },
          diffContent: { type: 'string', description: 'Full unified diff of the agentic change' },
          agentId: {
            type: 'string',
            description: 'Identifier of the calling agent (e.g. claude-code, cursor, devin)',
          },
          model: { type: 'string', description: 'Underlying foundation model used' },
          prompts: {
            type: 'array',
            items: { type: 'string' },
            description: 'Prompts issued to the agent to be hashed into provenance',
          },
        },
        required: ['commitSha', 'diffContent', 'agentId'],
        additionalProperties: false,
      },
    },
    {
      name: 'readylayer.replay_decision',
      description:
        'Replays a saved ReadyLayer decision snapshot by decision_hash or path and verifies byte-for-byte hash parity.',
      inputSchema: {
        type: 'object',
        properties: {
          hashOrPath: { type: 'string', description: 'Decision hash prefix or snapshot file path' },
        },
        required: ['hashOrPath'],
        additionalProperties: false,
      },
    },
    {
      name: 'readylayer.distill_rule',
      description:
        'Distills a post-incident diff or root-cause snippet into a deterministic ReadyLayer policy YAML rule and Vitest regression fixtures.',
      inputSchema: {
        type: 'object',
        properties: {
          incidentId: { type: 'string', description: 'Incident ticket or postmortem ID' },
          title: { type: 'string', description: 'Short incident title' },
          badDiff: { type: 'string', description: 'Diff or code snippet that caused the incident' },
          severity: {
            type: 'string',
            enum: ['critical', 'high', 'medium', 'low'],
            description: 'Severity level (default: high)',
          },
        },
        required: ['incidentId', 'title', 'badDiff'],
        additionalProperties: false,
      },
    },
    {
      name: 'readylayer.scan_prompt_injection',
      description:
        'Scans agent instruction files (AGENTS.md, CLAUDE.md, .cursorrules, SKILL.md) or diffs for prompt-injection overrides, Trojan Source Unicode characters, and exfiltration payloads.',
      inputSchema: {
        type: 'object',
        properties: {
          filePath: { type: 'string', description: 'Path of the instruction file or diff' },
          content: { type: 'string', description: 'Content to inspect' },
        },
        required: ['filePath', 'content'],
        additionalProperties: false,
      },
    },
    {
      name: 'readylayer.chaos_guard',
      description:
        'Runs ReadyLayer adversarial red-team self-test scenarios (slopsquatting, Tier-0 RLS tamper, prompt injection, secret leak, SSRF IMDS, replay tamper) and returns a defense scorecard.',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
    },
    {
      name: 'readylayer.get_compliance_policies',
      description:
        'Retrieves turn-key enterprise governance policy packs (OWASP LLM Top 10, NIST AI RMF, EU AI Act, SOC 2, HIPAA) so agents can adhere to enterprise guardrails.',
      inputSchema: {
        type: 'object',
        properties: {
          category: {
            type: 'string',
            enum: ['security', 'compliance', 'all'],
            description: 'Filter policies by category',
          },
        },
        additionalProperties: false,
      },
    },
  ];
}

export async function callTool(
  name: string,
  args?: Record<string, unknown>
): Promise<{ content: Array<{ type: 'text'; text: string }> }> {
  if (name === 'readylayer.health') {
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            ok: true,
            service: 'readylayer-enterprise-mcp',
            transport: 'stdio',
            capabilities: [
              'blast_radius',
              'slopsquatting_defense',
              'prompt_injection_firewall',
              'post_edit_verify',
              'autofix_code',
              'decision_replay',
              'incident_rule_distiller',
              'chaos_guard',
              'in_toto_attestation',
              'aibom',
              'compliance_policies',
            ],
            version: '2.1.0',
          }),
        },
      ],
    };
  }

  if (name === 'readylayer.echo') {
    const message = typeof args?.message === 'string' ? args.message : '';
    return {
      content: [{ type: 'text', text: message }],
    };
  }

  if (name === 'readylayer.check_blast_radius') {
    const { evaluateAgentBlastRadius } = await import('../agent-guard/blast-radius');
    const filePaths = Array.isArray(args?.filePaths)
      ? args.filePaths.filter((p): p is string => typeof p === 'string')
      : [];
    const evaluation = evaluateAgentBlastRadius(filePaths);
    return {
      content: [{ type: 'text', text: JSON.stringify(evaluation, null, 2) }],
    };
  }

  if (name === 'readylayer.scan_package') {
    const { inspectPackage } = await import('../agent-guard/package-slopsquatting');
    const packageName = typeof args?.packageName === 'string' ? args.packageName : '';
    const rawEco = typeof args?.ecosystem === 'string' ? (args.ecosystem as PackageEcosystem) : 'npm';
    const ecosystem: PackageEcosystem = VALID_ECOSYSTEMS.has(rawEco) ? rawEco : 'npm';
    const result = inspectPackage(packageName, ecosystem, {
      versionSpecifier:
        typeof args?.versionSpecifier === 'string' ? args.versionSpecifier : undefined,
      ageInDays: typeof args?.ageInDays === 'number' ? args.ageInDays : undefined,
      weeklyDownloads:
        typeof args?.weeklyDownloads === 'number' ? args.weeklyDownloads : undefined,
    });
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
    };
  }

  if (name === 'readylayer.preflight_check') {
    const [
      { evaluateAgentBlastRadius },
      { scanDiffForSlopsquatting },
      { redactSecrets },
      { computeDecisionHash },
      { sha256OfText },
    ] = await Promise.all([
      import('../agent-guard/blast-radius'),
      import('../agent-guard/package-slopsquatting'),
      import('../secrets/redaction'),
      import('../provenance/evidence-formats'),
      import('../provenance'),
    ]);

    const filePaths = Array.isArray(args?.filePaths)
      ? args.filePaths.filter((p): p is string => typeof p === 'string')
      : [];
    const diff = typeof args?.diff === 'string' ? args.diff : '';

    const blastRadius = evaluateAgentBlastRadius(filePaths);
    const slopsquatting = diff ? scanDiffForSlopsquatting(diff) : undefined;
    const secretScan = diff ? redactSecrets(diff, { logDetections: false }) : undefined;
    const secretsDetected = secretScan ? secretScan.secretsFound > 0 : false;

    const blocked =
      blastRadius.blockedAutonomousMerge ||
      (slopsquatting ? !slopsquatting.passed : false) ||
      secretsDetected;

    const policyVersionHash = sha256OfText('readylayer-mcp-preflight-v1');
    const decisionHash = computeDecisionHash({
      policyVersionHash,
      diffHash: diff ? sha256OfText(diff) : undefined,
      blocked,
      score: blocked
        ? Math.min(40, 100 - blastRadius.overallScore)
        : 100 - Math.round(blastRadius.overallScore / 4),
      rulesFired: [
        ...(blastRadius.blockedAutonomousMerge ? [`blast-radius.${blastRadius.highestTier}`] : []),
        ...(slopsquatting && !slopsquatting.passed ? ['supply-chain.slopsquatting'] : []),
        ...(secretsDetected ? ['security.secret-leak'] : []),
      ],
      findings: [],
    });

    const result = {
      decision: blocked ? 'BLOCKED' : 'APPROVED',
      policy_version_hash: policyVersionHash,
      decision_hash: decisionHash,
      blastRadius,
      slopsquatting,
      secrets: secretScan
        ? {
            secretsFound: secretScan.secretsFound,
            secretTypes: secretScan.secretTypes,
          }
        : undefined,
      governanceSummary: blocked
        ? 'Preflight check failed: Changes cross containment boundaries, introduce suspicious dependencies, or expose secrets.'
        : 'Preflight check passed: Changes within permissible autonomous thresholds.',
    };

    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
    };
  }

  if (name === 'readylayer.post_edit_verify') {
    const [
      { StaticAnalysisService },
      { evaluateAgentBlastRadius },
      { redactSecrets },
      { generateAutofixes },
      { computeDecisionHash },
      { sha256OfText },
    ] = await Promise.all([
      import('../../services/static-analysis'),
      import('../agent-guard/blast-radius'),
      import('../secrets/redaction'),
      import('../autofix'),
      import('../provenance/evidence-formats'),
      import('../provenance'),
    ]);

    const filePath = typeof args?.filePath === 'string' ? args.filePath : '';
    const content = typeof args?.content === 'string' ? args.content : '';

    const analyzer = new StaticAnalysisService();
    const issues = await analyzer.analyze(filePath, content);
    const blastRadius = evaluateAgentBlastRadius([filePath]);
    const secretScan = redactSecrets(content, { logDetections: false });
    const autofix = generateAutofixes(filePath, content, issues);

    const blockingIssues = issues.filter(
      (i) => i.severity === 'critical' || i.severity === 'high'
    );
    const blocked =
      blockingIssues.length > 0 ||
      secretScan.secretsFound > 0 ||
      blastRadius.blockedAutonomousMerge;
    const score = Math.max(
      0,
      100 -
        issues.filter((i) => i.severity === 'critical').length * 20 -
        issues.filter((i) => i.severity === 'high').length * 10 -
        issues.filter((i) => i.severity === 'medium').length * 5 -
        issues.filter((i) => i.severity === 'low').length * 2 -
        secretScan.secretsFound * 25
    );
    const policyVersionHash = sha256OfText('readylayer-mcp-post-edit-v1');
    const decisionHash = computeDecisionHash({
      policyVersionHash,
      diffHash: sha256OfText(content),
      blocked,
      score,
      rulesFired: issues.map((i) => i.ruleId),
      findings: issues,
    });

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              decision: blocked ? 'BLOCKED' : 'APPROVED',
              score,
              policy_version_hash: policyVersionHash,
              decision_hash: decisionHash,
              issuesCount: issues.length,
              issues,
              secrets: {
                secretsFound: secretScan.secretsFound,
                secretTypes: secretScan.secretTypes,
              },
              blastRadius,
              autofix: {
                availablePatches: autofix.patches.length,
                patches: autofix.patches,
                unifiedDiff: autofix.unifiedDiff,
              },
            },
            null,
            2
          ),
        },
      ],
    };
  }

  if (name === 'readylayer.autofix_code') {
    const [{ StaticAnalysisService }, { generateAutofixes }] = await Promise.all([
      import('../../services/static-analysis'),
      import('../autofix'),
    ]);
    const filePath = typeof args?.filePath === 'string' ? args.filePath : '';
    const content = typeof args?.content === 'string' ? args.content : '';
    const analyzer = new StaticAnalysisService();
    const issues = await analyzer.analyze(filePath, content);
    const autofix = generateAutofixes(filePath, content, issues);
    return {
      content: [{ type: 'text', text: JSON.stringify(autofix, null, 2) }],
    };
  }

  if (name === 'readylayer.replay_decision') {
    const { loadDecisionSnapshot, replayDecisionSnapshot } = await import('../provenance/replay');
    const hashOrPath = typeof args?.hashOrPath === 'string' ? args.hashOrPath : '';
    const snapshot = loadDecisionSnapshot(hashOrPath);
    const verification = await replayDecisionSnapshot(snapshot);
    return {
      content: [{ type: 'text', text: JSON.stringify(verification, null, 2) }],
    };
  }

  if (name === 'readylayer.distill_rule') {
    const { distillIncidentToPolicyRule } = await import('../policy/incident-distiller');
    const incidentId = typeof args?.incidentId === 'string' ? args.incidentId : 'INC-000';
    const title = typeof args?.title === 'string' ? args.title : 'Untitled incident';
    const badDiff = typeof args?.badDiff === 'string' ? args.badDiff : '';
    const severity =
      args?.severity === 'critical' ||
      args?.severity === 'high' ||
      args?.severity === 'medium' ||
      args?.severity === 'low'
        ? args.severity
        : 'high';

    const distilled = distillIncidentToPolicyRule({
      incidentId,
      title,
      badDiff,
      severity,
    });
    return {
      content: [{ type: 'text', text: JSON.stringify(distilled, null, 2) }],
    };
  }

  if (name === 'readylayer.attest_provenance') {
    const [{ evaluateAgentBlastRadius }, { generateInTotoAttestation }] = await Promise.all([
      import('../agent-guard/blast-radius'),
      import('../agent-guard/attestation'),
    ]);
    const commitSha = typeof args?.commitSha === 'string' ? args.commitSha : 'HEAD';
    const diffContent = typeof args?.diffContent === 'string' ? args.diffContent : '';
    const agentId = typeof args?.agentId === 'string' ? args.agentId : 'agent';
    const model = typeof args?.model === 'string' ? args.model : undefined;
    const prompts = Array.isArray(args?.prompts)
      ? args.prompts.filter((p): p is string => typeof p === 'string')
      : undefined;

    const blastRadius = evaluateAgentBlastRadius([]);
    const attestation = generateInTotoAttestation({
      commitSha,
      diffContent,
      agent: { id: agentId, model, prompts },
      blastRadius,
    });

    return {
      content: [{ type: 'text', text: JSON.stringify(attestation, null, 2) }],
    };
  }

  if (name === 'readylayer.scan_prompt_injection') {
    const { scanForPromptInjection } = await import('../agent-guard/prompt-injection-firewall');
    const filePath = typeof args?.filePath === 'string' ? args.filePath : 'AGENTS.md';
    const content = typeof args?.content === 'string' ? args.content : '';
    const result = scanForPromptInjection(filePath, content);
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
    };
  }

  if (name === 'readylayer.chaos_guard') {
    const { runChaosGuardSimulation } = await import('../agent-guard/chaos-guard');
    const report = await runChaosGuardSimulation();
    return {
      content: [{ type: 'text', text: JSON.stringify(report, null, 2) }],
    };
  }

  if (name === 'readylayer.get_compliance_policies') {
    const { getAllTemplates } = await import('../../services/policy-engine/templates');
    const category = typeof args?.category === 'string' ? args.category : 'all';
    let templates = getAllTemplates();
    if (category !== 'all') {
      templates = templates.filter((t) => t.category === category);
    }

    return {
      content: [{ type: 'text', text: JSON.stringify(templates, null, 2) }],
    };
  }

  throw new Error(`Unknown tool: ${name}`);
}

async function handleMessage(streams: StdioLike, message: string): Promise<void> {
  let request: JsonRpcRequest;
  try {
    request = JSON.parse(message) as JsonRpcRequest;
  } catch {
    streams.stderr.write('Invalid JSON message received\n');
    return;
  }

  if (request.jsonrpc !== '2.0' || !request.method) {
    sendResponse(streams.stdout, request.id, undefined, {
      code: -32600,
      message: 'Invalid Request',
    });
    return;
  }

  if (request.method === 'initialize') {
    sendResponse(streams.stdout, request.id, {
      protocolVersion: '2024-11-05',
      serverInfo: {
        name: 'readylayer-enterprise-mcp',
        version: '2.1.0',
      },
      capabilities: {
        tools: {
          listChanged: false,
        },
      },
    });
    return;
  }

  if (request.method === 'tools/list') {
    sendResponse(streams.stdout, request.id, { tools: getTools() });
    return;
  }

  if (request.method === 'tools/call') {
    const params = request.params ?? {};
    const name = typeof params.name === 'string' ? params.name : '';
    const args =
      typeof params.arguments === 'object' && params.arguments && !Array.isArray(params.arguments)
        ? (params.arguments as Record<string, unknown>)
        : {};

    try {
      const result = await callTool(name, args);
      sendResponse(streams.stdout, request.id, result);
    } catch (error) {
      sendResponse(streams.stdout, request.id, undefined, {
        code: -32602,
        message: error instanceof Error ? error.message : 'Tool call failed',
      });
    }
    return;
  }

  sendResponse(streams.stdout, request.id, undefined, {
    code: -32601,
    message: `Method not found: ${request.method}`,
  });
}

export async function startMcpServer(streams: StdioLike = process): Promise<void> {
  const rl = readline.createInterface({ input: streams.stdin, crlfDelay: Infinity });

  const shutdown = (): void => {
    rl.close();
  };

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  for await (const line of rl) {
    if (!line.trim()) {
      continue;
    }
    await handleMessage(streams, line);
  }
}
