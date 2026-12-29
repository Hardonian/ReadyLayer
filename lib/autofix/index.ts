/**
 * One-Click Deterministic Autofix Engine (#12)
 *
 * Generates minimal, verifiable, line-scoped remediation patches for deterministic
 * static analysis findings, secret leaks, and unsafe patterns. Emits:
 * - In-place patched content
 * - Unified diff hunks
 * - GitHub Pull Request ```suggestion blocks
 */

import type { Issue } from '../../services/static-analysis';

export interface AutofixPatch {
  ruleId: string;
  file: string;
  line: number;
  originalLine: string;
  replacementLine: string;
  rationale: string;
  confidence: number;
  githubSuggestion: string;
}

export interface AutofixResult {
  file: string;
  patches: AutofixPatch[];
  patchedContent: string;
  changed: boolean;
  unifiedDiff: string;
}

interface LineFixRule {
  match: (issue: Issue, line: string) => boolean;
  transform: (line: string, issue: Issue) => { replacement: string; rationale: string; confidence: number } | null;
}

const LINE_FIX_RULES: LineFixRule[] = [
  // Replace `as any` with `as unknown`
  {
    match: (issue, line) =>
      (issue.ruleId === 'founder.type-erosion' ||
        issue.ruleId.includes('any') ||
        issue.ruleId.includes('type-safety')) &&
      /\bas\s+any\b/.test(line),
    transform: (line) => ({
      replacement: line.replace(/\bas\s+any\b/g, 'as unknown'),
      rationale: 'Narrow unsafe `as any` cast to `as unknown` to preserve strict TypeScript checking.',
      confidence: 0.92,
    }),
  },
  // Replace explicit `: any` annotation with `: unknown`
  {
    match: (issue, line) =>
      (issue.ruleId === 'founder.type-erosion' ||
        issue.ruleId.includes('any') ||
        issue.ruleId.includes('type-safety')) &&
      /:\s*any\b/.test(line),
    transform: (line) => ({
      replacement: line.replace(/:\s*any\b/g, ': unknown'),
      rationale: 'Replace explicit `any` type annotation with `unknown` for fail-closed type safety.',
      confidence: 0.9,
    }),
  },
  // Replace `var ` declarations with `const `
  {
    match: (_issue, line) => /^\s*var\s+/.test(line),
    transform: (line) => ({
      replacement: line.replace(/^(\s*)var(\s+)/, '$1const$2'),
      rationale: 'Replace function-scoped `var` with block-scoped `const`.',
      confidence: 0.85,
    }),
  },
  // Replace `Math.random()` in security/token contexts with crypto.randomUUID()
  {
    match: (issue, line) =>
      (issue.ruleId.includes('random') || issue.ruleId.includes('crypto') || issue.ruleId.includes('insecure')) &&
      /Math\.random\(\)/.test(line),
    transform: (line) => ({
      replacement: line.replace(/Math\.random\(\)/g, 'crypto.randomUUID()'),
      rationale: 'Replace non-cryptographic `Math.random()` with CSPRNG `crypto.randomUUID()`.',
      confidence: 0.8,
    }),
  },
  // Replace `http://` external URLs (non-localhost) with `https://`
  {
    match: (issue, line) =>
      (issue.ruleId.includes('http') || issue.ruleId.includes('tls') || issue.ruleId.includes('transport')) &&
      /http:\/\/(?!localhost|127\.0\.0\.1)/i.test(line),
    transform: (line) => ({
      replacement: line.replace(/http:\/\/(?!localhost|127\.0\.0\.1)/gi, 'https://'),
      rationale: 'Upgrade plaintext HTTP endpoint to HTTPS.',
      confidence: 0.95,
    }),
  },
  // Replace hardcoded API key/secret literal assignments with process.env lookup
  {
    match: (issue, line) =>
      (issue.ruleId === 'security.secrets' ||
        issue.ruleId.includes('secret') ||
        issue.ruleId.includes('credential') ||
        issue.ruleId.includes('hardcoded')) &&
      /(const|let|var)\s+([A-Za-z0-9_]+)\s*=\s*['"][^'"]+['"]/.test(line),
    transform: (line) => {
      const m = line.match(/^(\s*(?:export\s+)?(?:const|let|var)\s+)([A-Za-z0-9_]+)(\s*=\s*)['"][^'"]+['"](;?)$/);
      if (!m) return null;
      const envName = m[2].replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
      return {
        replacement: `${m[1]}${m[2]}${m[3]}process.env.${envName} ?? ''${m[4]}`,
        rationale: `Load secret from environment variable \`process.env.${envName}\` instead of hardcoding credentials.`,
        confidence: 0.95,
      };
    },
  },
  // Replace `innerHTML =` with `textContent =`
  {
    match: (issue, line) =>
      (issue.ruleId.includes('xss') || issue.ruleId.includes('html') || issue.ruleId.includes('injection')) &&
      /\.innerHTML\s*=/.test(line),
    transform: (line) => ({
      replacement: line.replace(/\.innerHTML(\s*=)/g, '.textContent$1'),
      rationale: 'Use `.textContent` instead of `.innerHTML` to prevent DOM XSS injection.',
      confidence: 0.88,
    }),
  },
  // Replace `==` / `!=` with strict equality when flagged
  {
    match: (issue, line) =>
      (issue.ruleId.includes('eqeqeq') || issue.ruleId === 'junior.best-practices') &&
      /(^|[^=!<>])==([^=]|$)/.test(line),
    transform: (line) => ({
      replacement: line.replace(/([^=!<>])==([^=])/g, '$1===$2'),
      rationale: 'Use strict equality (`===`) to avoid implicit type coercion bugs.',
      confidence: 0.93,
    }),
  },
  // Replace `console.log(` in production code with structured logger when flagged
  {
    match: (issue, line) =>
      (issue.ruleId.includes('console') ||
        issue.ruleId === 'junior.best-practices' ||
        issue.ruleId === 'enterprise.consistency') &&
      /console\.log\(/.test(line),
    transform: (line) => ({
      replacement: line.replace(/console\.log\(/g, 'logger.info('),
      rationale: 'Replace unstructured `console.log` with redacted structured `logger.info`.',
      confidence: 0.82,
    }),
  },
  // Replace `eval(` with safe JSON.parse hint when flagged
  {
    match: (_issue, line) => /\beval\s*\(/.test(line),
    transform: (line) => ({
      replacement: line.replace(/\beval\s*\(/g, 'JSON.parse('),
      rationale: 'Replace dangerous `eval()` with safe `JSON.parse()` (review if dynamic execution is unnecessary).',
      confidence: 0.78,
    }),
  },
];

/**
 * Format a GitHub Pull Request suggested-change markdown block for a line replacement.
 */
export function formatGitHubSuggestion(replacementLine: string, rationale: string): string {
  return [rationale, '', '```suggestion', replacementLine, '```'].join('\n');
}

/**
 * Generate a compact unified diff between original and patched file contents.
 */
export function buildUnifiedDiff(
  filePath: string,
  originalLines: readonly string[],
  patchedLines: readonly string[],
  changedLineIndices: readonly number[]
): string {
  if (changedLineIndices.length === 0) return '';
  const normalized = filePath.replace(/\\/g, '/');
  const out: string[] = [`--- a/${normalized}`, `+++ b/${normalized}`];

  for (const idx of changedLineIndices) {
    const lineNum = idx + 1;
    out.push(`@@ -${lineNum},1 +${lineNum},1 @@`);
    out.push(`-${originalLines[idx] ?? ''}`);
    out.push(`+${patchedLines[idx] ?? ''}`);
  }
  return out.join('\n');
}

/**
 * Deterministically generate minimal autofix patches for a file's findings.
 */
export function generateAutofixes(
  filePath: string,
  content: string,
  issues: readonly Issue[]
): AutofixResult {
  const originalLines = content.split('\n');
  const patchedLines = [...originalLines];
  const patches: AutofixPatch[] = [];
  const touchedIndices = new Set<number>();

  // Sort issues deterministically by line, then ruleId
  const sortedIssues = [...issues].sort((a, b) =>
    a.line !== b.line ? a.line - b.line : a.ruleId.localeCompare(b.ruleId)
  );

  for (const issue of sortedIssues) {
    const lineIdx = issue.line - 1;
    if (lineIdx < 0 || lineIdx >= patchedLines.length) continue;

    const currentLine = patchedLines[lineIdx] ?? '';
    for (const rule of LINE_FIX_RULES) {
      if (!rule.match(issue, currentLine)) continue;
      const result = rule.transform(currentLine, issue);
      if (!result || result.replacement === currentLine) continue;

      patchedLines[lineIdx] = result.replacement;
      touchedIndices.add(lineIdx);
      patches.push({
        ruleId: issue.ruleId,
        file: filePath.replace(/\\/g, '/'),
        line: issue.line,
        originalLine: originalLines[lineIdx] ?? '',
        replacementLine: result.replacement,
        rationale: result.rationale,
        confidence: result.confidence,
        githubSuggestion: formatGitHubSuggestion(result.replacement, result.rationale),
      });
      break;
    }
  }

  const changedIndices = Array.from(touchedIndices).sort((a, b) => a - b);
  const patchedContent = patchedLines.join('\n');

  return {
    file: filePath.replace(/\\/g, '/'),
    patches,
    patchedContent,
    changed: changedIndices.length > 0,
    unifiedDiff: buildUnifiedDiff(filePath, originalLines, patchedLines, changedIndices),
  };
}
