/**
 * Universal Language Server Protocol (LSP) Server (#61)
 *
 * Brings real-time ReadyLayer governance diagnostics, "Explain This Rule" hover
 * cards, and one-click Autofix code actions to VS Code, Cursor, Neovim, Zed,
 * Helix, and Emacs over standard LSP stdio framing (`Content-Length: ...\r\n\r\n`).
 */

import { fileURLToPath } from 'node:url';
import { StaticAnalysisService, type Issue } from '../../services/static-analysis';
import { generateAutofixes } from '../autofix';
import { classifyFileRisk } from '../agent-guard/blast-radius';

export interface LspPosition {
  line: number;
  character: number;
}

export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

export interface LspDiagnostic {
  range: LspRange;
  severity: 1 | 2 | 3 | 4; // 1=Error, 2=Warning, 3=Info, 4=Hint
  code: string;
  source: 'readylayer';
  message: string;
}

export interface LspCodeAction {
  title: string;
  kind: 'quickfix';
  edit: {
    changes: Record<string, Array<{ range: LspRange; newText: string }>>;
  };
}

interface LspMessage {
  jsonrpc: '2.0';
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface DocumentState {
  uri: string;
  filePath: string;
  text: string;
  issues: Issue[];
}

function uriToPath(uri: string): string {
  try {
    if (uri.startsWith('file://')) {
      return fileURLToPath(uri);
    }
  } catch {
    // Fallback for non-standard virtual URIs
  }
  return uri;
}

function issueSeverityToLsp(severity: Issue['severity']): 1 | 2 | 3 | 4 {
  if (severity === 'critical' || severity === 'high') return 1;
  if (severity === 'medium') return 2;
  return 3;
}

export function issuesToLspDiagnostics(issues: readonly Issue[]): LspDiagnostic[] {
  return issues.map((issue) => {
    const lineIdx = Math.max(0, issue.line - 1);
    const colIdx = Math.max(0, (issue.column ?? 1) - 1);
    return {
      range: {
        start: { line: lineIdx, character: colIdx },
        end: { line: lineIdx, character: colIdx + 80 },
      },
      severity: issueSeverityToLsp(issue.severity),
      code: issue.ruleId,
      source: 'readylayer',
      message: issue.fix ? `${issue.message} — Fix: ${issue.fix}` : issue.message,
    };
  });
}

export class ReadyLayerLspEngine {
  private readonly analyzer = new StaticAnalysisService();
  private readonly documents = new Map<string, DocumentState>();

  async analyzeDocument(uri: string, text: string): Promise<LspDiagnostic[]> {
    const filePath = uriToPath(uri);
    const issues = await this.analyzer.analyze(filePath, text);
    this.documents.set(uri, { uri, filePath, text, issues });
    return issuesToLspDiagnostics(issues);
  }

  closeDocument(uri: string): void {
    this.documents.delete(uri);
  }

  getHover(uri: string, position: LspPosition): { contents: { kind: 'markdown'; value: string } } | null {
    const doc = this.documents.get(uri);
    if (!doc) return null;

    const targetLine = position.line + 1;
    const matching = doc.issues.filter((i) => i.line === targetLine);
    if (matching.length === 0) return null;

    const risk = classifyFileRisk(doc.filePath);
    const sections = matching.map((issue) =>
      [
        `### ReadyLayer Rule: \`${issue.ruleId}\` (${issue.severity.toUpperCase()})`,
        issue.message,
        issue.fix ? `**Recommended Fix:** ${issue.fix}` : '',
        `**Blast Radius Perimeter:** \`${risk.tier}\` — ${risk.reason}`,
      ]
        .filter(Boolean)
        .join('\n\n')
    );

    return {
      contents: {
        kind: 'markdown',
        value: sections.join('\n\n---\n\n'),
      },
    };
  }

  getCodeActions(uri: string, range: LspRange): LspCodeAction[] {
    const doc = this.documents.get(uri);
    if (!doc) return [];

    const startLine = range.start.line + 1;
    const endLine = range.end.line + 1;
    const overlapping = doc.issues.filter((i) => i.line >= startLine && i.line <= endLine);
    if (overlapping.length === 0) return [];

    const autofix = generateAutofixes(doc.filePath, doc.text, overlapping);
    return autofix.patches.map((patch) => {
      const lineIdx = Math.max(0, patch.line - 1);
      return {
        title: `ReadyLayer Autofix (${patch.ruleId}): ${patch.rationale}`,
        kind: 'quickfix',
        edit: {
          changes: {
            [uri]: [
              {
                range: {
                  start: { line: lineIdx, character: 0 },
                  end: { line: lineIdx, character: patch.originalLine.length },
                },
                newText: patch.replacementLine,
              },
            ],
          },
        },
      };
    });
  }
}

function writeLspFrame(out: NodeJS.WritableStream, payload: Record<string, unknown>): void {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'utf8');
  out.write(Buffer.concat([header, body]));
}

/**
 * Start the stdio Language Server Protocol daemon (`readylayer lsp`).
 */
export function startLspServer(
  stdin: NodeJS.ReadableStream = process.stdin,
  stdout: NodeJS.WritableStream = process.stdout
): void {
  const engine = new ReadyLayerLspEngine();
  let buffer = Buffer.alloc(0);

  const handleMessage = async (msg: LspMessage): Promise<void> => {
    const id = msg.id;

    if (msg.method === 'initialize') {
      writeLspFrame(stdout, {
        jsonrpc: '2.0',
        id,
        result: {
          capabilities: {
            textDocumentSync: 1, // Full document sync
            hoverProvider: true,
            codeActionProvider: true,
          },
          serverInfo: {
            name: 'readylayer-lsp',
            version: '1.0.0',
          },
        },
      });
      return;
    }

    if (msg.method === 'shutdown') {
      writeLspFrame(stdout, { jsonrpc: '2.0', id, result: null });
      return;
    }

    if (msg.method === 'exit') {
      process.exit(0);
    }

    if (msg.method === 'textDocument/didOpen') {
      const td = msg.params?.textDocument as { uri?: string; text?: string } | undefined;
      if (td?.uri && typeof td.text === 'string') {
        const diagnostics = await engine.analyzeDocument(td.uri, td.text);
        writeLspFrame(stdout, {
          jsonrpc: '2.0',
          method: 'textDocument/publishDiagnostics',
          params: { uri: td.uri, diagnostics },
        });
      }
      return;
    }

    if (msg.method === 'textDocument/didChange') {
      const td = msg.params?.textDocument as { uri?: string } | undefined;
      const changes = msg.params?.contentChanges as Array<{ text?: string }> | undefined;
      const latestText = changes?.[changes.length - 1]?.text;
      if (td?.uri && typeof latestText === 'string') {
        const diagnostics = await engine.analyzeDocument(td.uri, latestText);
        writeLspFrame(stdout, {
          jsonrpc: '2.0',
          method: 'textDocument/publishDiagnostics',
          params: { uri: td.uri, diagnostics },
        });
      }
      return;
    }

    if (msg.method === 'textDocument/didClose') {
      const td = msg.params?.textDocument as { uri?: string } | undefined;
      if (td?.uri) {
        engine.closeDocument(td.uri);
        writeLspFrame(stdout, {
          jsonrpc: '2.0',
          method: 'textDocument/publishDiagnostics',
          params: { uri: td.uri, diagnostics: [] },
        });
      }
      return;
    }

    if (msg.method === 'textDocument/hover') {
      const td = msg.params?.textDocument as { uri?: string } | undefined;
      const position = msg.params?.position as LspPosition | undefined;
      const hover = td?.uri && position ? engine.getHover(td.uri, position) : null;
      writeLspFrame(stdout, { jsonrpc: '2.0', id, result: hover });
      return;
    }

    if (msg.method === 'textDocument/codeAction') {
      const td = msg.params?.textDocument as { uri?: string } | undefined;
      const range = msg.params?.range as LspRange | undefined;
      const actions = td?.uri && range ? engine.getCodeActions(td.uri, range) : [];
      writeLspFrame(stdout, { jsonrpc: '2.0', id, result: actions });
      return;
    }

    if (typeof id !== 'undefined') {
      writeLspFrame(stdout, { jsonrpc: '2.0', id, result: null });
    }
  };

  stdin.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (true) {
      const sepIndex = buffer.indexOf('\r\n\r\n');
      if (sepIndex === -1) break;

      const headerStr = buffer.subarray(0, sepIndex).toString('ascii');
      const match = headerStr.match(/Content-Length:\s*(\d+)/i);
      if (!match) {
        buffer = buffer.subarray(sepIndex + 4);
        continue;
      }

      const length = Number.parseInt(match[1], 10);
      const bodyStart = sepIndex + 4;
      if (buffer.length < bodyStart + length) break;

      const bodyText = buffer.subarray(bodyStart, bodyStart + length).toString('utf8');
      buffer = buffer.subarray(bodyStart + length);

      try {
        const parsed = JSON.parse(bodyText) as LspMessage;
        void handleMessage(parsed);
      } catch {
        // Ignore malformed JSON-RPC frame
      }
    }
  });
}
