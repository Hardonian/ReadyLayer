/**
 * One-Command Agent Auto-Wiring (#3: `readylayer connect`)
 *
 * Detects supported AI coding clients in a repository workspace (Claude Code,
 * Cursor, Windsurf, VS Code, Cline) and non-destructively merges ReadyLayer's
 * MCP governance guard server entry into their config files.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

export type SupportedAgentClient = 'claude-code' | 'cursor' | 'windsurf' | 'vscode' | 'cline';

export interface AgentClientTarget {
  client: SupportedAgentClient;
  label: string;
  relativeConfigPath: string;
  rootKey: 'mcpServers' | 'servers';
  detected: boolean;
  alreadyConfigured: boolean;
}

export interface AgentConnectAction {
  client: SupportedAgentClient;
  configPath: string;
  status: 'configured' | 'already-configured' | 'planned';
  entry: Record<string, unknown>;
}

const CLIENT_SPECS: Array<{
  client: SupportedAgentClient;
  label: string;
  relativeConfigPath: string;
  detectPaths: string[];
  rootKey: 'mcpServers' | 'servers';
}> = [
  {
    client: 'claude-code',
    label: 'Claude Code',
    relativeConfigPath: '.mcp.json',
    detectPaths: ['.mcp.json', 'CLAUDE.md', '.claude'],
    rootKey: 'mcpServers',
  },
  {
    client: 'cursor',
    label: 'Cursor',
    relativeConfigPath: '.cursor/mcp.json',
    detectPaths: ['.cursor', '.cursorrules'],
    rootKey: 'mcpServers',
  },
  {
    client: 'windsurf',
    label: 'Windsurf',
    relativeConfigPath: '.windsurf/mcp.json',
    detectPaths: ['.windsurf', '.windsurfrules'],
    rootKey: 'mcpServers',
  },
  {
    client: 'vscode',
    label: 'VS Code / GitHub Copilot',
    relativeConfigPath: '.vscode/mcp.json',
    detectPaths: ['.vscode'],
    rootKey: 'servers',
  },
  {
    client: 'cline',
    label: 'Cline',
    relativeConfigPath: '.cline/mcp.json',
    detectPaths: ['.cline', '.clinerules'],
    rootKey: 'mcpServers',
  },
];

function readJsonRecord(filePath: string): Record<string, unknown> {
  if (!fs.existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Treat malformed file defensively; caller avoids clobbering without apply
  }
  return {};
}

export function buildReadyLayerMcpEntry(runner: 'npx' | 'local' = 'npx'): Record<string, unknown> {
  if (runner === 'local') {
    return {
      command: 'npx',
      args: ['tsx', 'cli/readylayer-cli.ts', 'mcp', 'serve'],
    };
  }
  return {
    command: 'npx',
    args: ['-y', '@readylayer/cli', 'mcp', 'serve'],
  };
}

/**
 * Inspect workspace to detect installed/configured AI agent clients.
 */
export function detectAgentClients(workspaceDir: string): AgentClientTarget[] {
  return CLIENT_SPECS.map((spec) => {
    const fullConfigPath = path.join(workspaceDir, spec.relativeConfigPath);
    const detected = spec.detectPaths.some((p) => fs.existsSync(path.join(workspaceDir, p)));
    const existing = readJsonRecord(fullConfigPath);
    const rootMap = existing[spec.rootKey];
    const alreadyConfigured = Boolean(
      rootMap &&
        typeof rootMap === 'object' &&
        !Array.isArray(rootMap) &&
        'readylayer' in (rootMap as Record<string, unknown>)
    );

    return {
      client: spec.client,
      label: spec.label,
      relativeConfigPath: spec.relativeConfigPath,
      rootKey: spec.rootKey,
      detected,
      alreadyConfigured,
    };
  });
}

/**
 * Wire ReadyLayer's MCP server into selected or auto-detected agent clients.
 */
export function connectAgentClients(options: {
  workspaceDir: string;
  clients?: SupportedAgentClient[];
  runner?: 'npx' | 'local';
  apply?: boolean;
}): AgentConnectAction[] {
  const detectedTargets = detectAgentClients(options.workspaceDir);
  const selectedTargets =
    options.clients && options.clients.length > 0
      ? detectedTargets.filter((t) => options.clients?.includes(t.client))
      : detectedTargets.filter((t) => t.detected);

  // Default to Claude Code `.mcp.json` when no specific agent client directory exists yet
  const effectiveTargets =
    selectedTargets.length > 0
      ? selectedTargets
      : detectedTargets.filter((t) => t.client === 'claude-code');

  const entry = buildReadyLayerMcpEntry(options.runner ?? 'npx');
  const actions: AgentConnectAction[] = [];

  for (const target of effectiveTargets) {
    const configPath = path.join(options.workspaceDir, target.relativeConfigPath);
    if (target.alreadyConfigured) {
      actions.push({
        client: target.client,
        configPath,
        status: 'already-configured',
        entry,
      });
      continue;
    }

    if (options.apply) {
      const existing = readJsonRecord(configPath);
      const existingServers =
        existing[target.rootKey] &&
        typeof existing[target.rootKey] === 'object' &&
        !Array.isArray(existing[target.rootKey])
          ? (existing[target.rootKey] as Record<string, unknown>)
          : {};

      const updated: Record<string, unknown> = {
        ...existing,
        [target.rootKey]: {
          ...existingServers,
          readylayer: entry,
        },
      };

      fs.mkdirSync(path.dirname(configPath), { recursive: true });
      fs.writeFileSync(configPath, `${JSON.stringify(updated, null, 2)}\n`, 'utf8');
      actions.push({
        client: target.client,
        configPath,
        status: 'configured',
        entry,
      });
    } else {
      actions.push({
        client: target.client,
        configPath,
        status: 'planned',
        entry,
      });
    }
  }

  return actions;
}
