/**
 * Package Slopsquatting & Hallucination Detector
 *
 * Protects software repositories from AI hallucinated packages and slopsquatting attacks.
 * When LLMs/agents generate code, they frequently invent non-existent package names.
 * Attackers register these hallucinated names on npm/PyPI/crates/Go to achieve RCE.
 *
 * ReadyLayer deterministically flags hallucination risk based on:
 * - Package creation age, maintainer count, and download velocity heuristics
 * - High-risk synthetic namespace patterns & suspicious AI suffixes/prefixes
 * - Non-ASCII / homoglyph confusable characters
 * - Unverified remote URL / tarball / git dependency specifiers
 * - Levenshtein / typo-distance against curated popular packages
 * - Structural analysis of dependency additions in manifests & lockfiles
 */

import { createHash } from 'crypto';

export type SlopsquattingRiskLevel = 'SAFE' | 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type PackageEcosystem = 'npm' | 'pypi' | 'crates' | 'go';

export interface PackageInspectionMetadata {
  isNewlyRegistered?: boolean;
  weeklyDownloads?: number;
  ageInDays?: number;
  maintainerCount?: number;
  versionSpecifier?: string;
}

export interface PackageInspectionResult {
  packageName: string;
  ecosystem: PackageEcosystem;
  riskLevel: SlopsquattingRiskLevel;
  score: number; // 0 (safe) to 100 (critical hallucination risk)
  reasons: string[];
  remediation: string;
  isKnownPopular: boolean;
  sha256: string;
}

// Curated list of top verified baseline packages
const POPULAR_NPM_PACKAGES = new Set([
  'react', 'react-dom', 'next', 'express', 'lodash', 'axios', 'typescript',
  'zod', 'tailwind-merge', 'clsx', 'lucide-react', 'prisma', '@prisma/client',
  'vitest', 'jest', 'eslint', 'prettier', 'dotenv', 'pino', 'redis', 'stripe',
  '@supabase/supabase-js', '@supabase/ssr', '@tanstack/react-query',
  'framer-motion', 'commander', 'tailwindcss', 'postcss', 'tsx', 'vite',
  'js-yaml', 'playwright', '@playwright/test', 'class-variance-authority',
]);

const POPULAR_PYPI_PACKAGES = new Set([
  'requests', 'numpy', 'pandas', 'scipy', 'django', 'flask', 'fastapi',
  'pydantic', 'sqlalchemy', 'pytest', 'black', 'boto3', 'openai', 'anthropic',
  'langchain', 'llama-index', 'transformers', 'torch', 'uvicorn', 'celery',
  'httpx', 'ruff', 'mypy', 'aiohttp',
]);

const POPULAR_CRATES_PACKAGES = new Set([
  'serde', 'serde_json', 'tokio', 'clap', 'anyhow', 'thiserror', 'tracing',
  'reqwest', 'axum', 'sha2', 'hex', 'uuid', 'chrono', 'regex',
]);

// Suspicious keywords frequently hallucinated by LLMs in synthetic package names
const SUSPICIOUS_SYNTHETIC_STEMS = [
  'fast-auth', 'jwt-helper', 'safe-eval', 'sql-guard', 'vault-client',
  'super-logger', 'ai-connector', 'prompt-filter', 'cloud-sync-pro',
  'secure-session-utils', 'crypto-fast-kit', 'token-checker-v2',
  'auth-shield-pro', 'llm-sanitizer-kit', 'auto-migrate-helper',
];

const UNVERIFIED_URL_SPECIFIER = /^(?:https?:\/\/|git\+|git:\/\/|github:|gitlab:|bitbucket:|file:|link:)/i;
const NON_ASCII_PATTERN = /[^\x20-\x7E]/;

/**
 * Calculates Levenshtein distance between two strings
 */
function levenshteinDistance(a: string, b: string): number {
  const matrix: number[][] = [];

  for (let i = 0; i <= b.length; i++) {
    matrix[i] = [i];
  }
  for (let j = 0; j <= a.length; j++) {
    matrix[0][j] = j;
  }

  for (let i = 1; i <= b.length; i++) {
    for (let j = 1; j <= a.length; j++) {
      if (b.charAt(i - 1) === a.charAt(j - 1)) {
        matrix[i][j] = matrix[i - 1][j - 1];
      } else {
        matrix[i][j] = Math.min(
          matrix[i - 1][j - 1] + 1, // substitution
          matrix[i][j - 1] + 1,     // insertion
          matrix[i - 1][j] + 1      // deletion
        );
      }
    }
  }

  return matrix[b.length][a.length];
}

function getPopularSet(ecosystem: PackageEcosystem): Set<string> {
  if (ecosystem === 'pypi') return POPULAR_PYPI_PACKAGES;
  if (ecosystem === 'crates') return POPULAR_CRATES_PACKAGES;
  return POPULAR_NPM_PACKAGES;
}

/**
 * Inspect a single package for hallucination / slopsquatting risk
 */
export function inspectPackage(
  packageName: string,
  ecosystem: PackageEcosystem = 'npm',
  metadata?: PackageInspectionMetadata
): PackageInspectionResult {
  const reasons: string[] = [];
  let score = 0;

  const normalized = packageName.toLowerCase().trim();
  const popularSet = getPopularSet(ecosystem);
  const isKnown = popularSet.has(normalized);

  // Even known packages must not use unverified remote URL specifiers
  const hasUnverifiedSpecifier = Boolean(
    metadata?.versionSpecifier && UNVERIFIED_URL_SPECIFIER.test(metadata.versionSpecifier.trim())
  );

  if (isKnown && !hasUnverifiedSpecifier) {
    return {
      packageName,
      ecosystem,
      riskLevel: 'SAFE',
      score: 0,
      reasons: ['Verified high-reputation package in registry canonical index'],
      remediation: 'No action required.',
      isKnownPopular: true,
      sha256: createHash('sha256').update(`${ecosystem}:${packageName}`).digest('hex'),
    };
  }

  if (hasUnverifiedSpecifier) {
    score += 65;
    reasons.push(
      `Dependency specifies unverified remote/VCS/local source '${metadata?.versionSpecifier}' instead of pinned registry version`
    );
  }

  // Check 0: Homoglyph / non-ASCII package name spoofing
  if (NON_ASCII_PATTERN.test(packageName)) {
    score += 75;
    reasons.push('Package name contains non-ASCII or potential homoglyph characters');
  }

  // Check 1: Suspicious synthetic stems common in AI hallucinations
  for (const stem of SUSPICIOUS_SYNTHETIC_STEMS) {
    if (normalized.includes(stem)) {
      score += 55;
      reasons.push(`Contains synthetic token signature '${stem}' frequently hallucinated by code-gen models`);
      break;
    }
  }

  // Check 2: Typosquatting distance against popular packages
  if (!isKnown) {
    for (const popular of popularSet) {
      const dist = levenshteinDistance(normalized, popular);
      if (dist === 1 && normalized.length > 3) {
        score += 55;
        reasons.push(`Suspicious 1-character typo-distance from established package '${popular}' (Typosquatting risk)`);
        break;
      } else if (dist === 2 && normalized.length > 6) {
        score += 30;
        reasons.push(`Close edit-distance (2) to popular package '${popular}'`);
        break;
      }
    }
  }

  // Check 3: Scoped package name imitation
  if (normalized.startsWith('@') && !normalized.includes('/')) {
    score += 40;
    reasons.push('Malformed package scope format');
  }

  // Check 4: Metadata signals if provided (e.g. from registry query or CI context)
  if (metadata) {
    if (metadata.isNewlyRegistered || (metadata.ageInDays !== undefined && metadata.ageInDays < 14)) {
      score += 40;
      reasons.push(`Package was registered very recently (${metadata.ageInDays ?? '<14'} days ago)`);
    }
    if (metadata.weeklyDownloads !== undefined && metadata.weeklyDownloads < 100) {
      score += 25;
      reasons.push(`Extremely low download velocity (${metadata.weeklyDownloads} downloads/week)`);
    }
    if (metadata.maintainerCount !== undefined && metadata.maintainerCount <= 0) {
      score += 30;
      reasons.push('Package has no verified registry maintainers');
    }
  }

  // Default baseline for unverified non-popular packages
  if (reasons.length === 0) {
    score = 15;
    reasons.push('Package is not in curated high-reputation index; manual verification recommended');
  }

  // Normalize score
  score = Math.min(100, Math.max(0, score));

  let riskLevel: SlopsquattingRiskLevel = 'SAFE';
  if (score >= 70) riskLevel = 'CRITICAL';
  else if (score >= 50) riskLevel = 'HIGH';
  else if (score >= 25) riskLevel = 'MEDIUM';
  else if (score > 10) riskLevel = 'LOW';

  const remediation =
    riskLevel === 'CRITICAL' || riskLevel === 'HIGH'
      ? `Block installation. Verify whether '${packageName}' was hallucinated by an AI agent. Check official registry and verify package author identity.`
      : `Verify '${packageName}' matches your intended package and lockfile checksum.`;

  return {
    packageName,
    ecosystem,
    riskLevel,
    score,
    reasons,
    remediation,
    isKnownPopular: isKnown,
    sha256: createHash('sha256').update(`${ecosystem}:${packageName}:${score}`).digest('hex'),
  };
}

export interface ExtractedDependency {
  name: string;
  ecosystem: PackageEcosystem;
  versionSpecifier?: string;
}

const PACKAGE_JSON_META_KEYS = new Set([
  'name', 'version', 'description', 'main', 'module', 'types', 'license',
  'author', 'private', 'type', 'scripts', 'dependencies', 'devDependencies',
  'peerDependencies', 'optionalDependencies', 'overrides', 'engines',
  'workspaces', 'homepage', 'repository', 'bugs',
]);

/**
 * Extract dependencies added in a git diff or manifest content across npm, PyPI, Cargo, and Go.
 */
export function extractAddedDependenciesFromDiff(
  diffContent: string
): ExtractedDependency[] {
  const seen = new Map<string, ExtractedDependency>();
  const lines = diffContent.split('\n');

  let activeEcosystem: PackageEcosystem | null = null;
  let inCargoDeps = false;

  const record = (dep: ExtractedDependency): void => {
    const key = `${dep.ecosystem}:${dep.name}`;
    if (!seen.has(key)) {
      seen.set(key, dep);
    }
  };

  for (const line of lines) {
    if (line.startsWith('diff --git') || line.startsWith('---') || line.startsWith('+++')) {
      if (line.includes('package.json') || line.includes('package-lock.json')) {
        activeEcosystem = 'npm';
        inCargoDeps = false;
      } else if (line.includes('requirements') && line.includes('.txt')) {
        activeEcosystem = 'pypi';
        inCargoDeps = false;
      } else if (line.includes('pyproject.toml')) {
        activeEcosystem = 'pypi';
        inCargoDeps = false;
      } else if (line.includes('Cargo.toml')) {
        activeEcosystem = 'crates';
        inCargoDeps = false;
      } else if (line.includes('go.mod')) {
        activeEcosystem = 'go';
        inCargoDeps = false;
      } else if (line.startsWith('diff --git')) {
        activeEcosystem = null;
        inCargoDeps = false;
      }
      continue;
    }

    if (activeEcosystem === 'crates' && /^\+?\s*\[(?:dev-|build-)?dependencies\]/i.test(line)) {
      inCargoDeps = true;
      continue;
    }
    if (activeEcosystem === 'crates' && /^\+?\s*\[/.test(line)) {
      inCargoDeps = false;
    }

    // Check for added lines
    if (line.startsWith('+') && !line.startsWith('+++')) {
      const addedText = line.substring(1).trim();
      if (!addedText || addedText.startsWith('#') || addedText.startsWith('//')) {
        continue;
      }

      // npm package.json dependency match: "package-name": "^1.0.0",
      if (activeEcosystem === 'npm' || (activeEcosystem === null && addedText.includes('":'))) {
        const match = addedText.match(/^"([^"]+)":\s*"([^"]*)"/);
        if (match && match[1] && !PACKAGE_JSON_META_KEYS.has(match[1]) && !match[1].startsWith('//')) {
          record({
            name: match[1],
            ecosystem: 'npm',
            versionSpecifier: match[2],
          });
        }
      }

      // Python requirements.txt / pyproject.toml dependency match: package-name==1.0.0
      if (
        activeEcosystem === 'pypi' ||
        (activeEcosystem === null && /^[a-zA-Z0-9_.-]+[=<>~!]=/.test(addedText))
      ) {
        const cleaned = addedText.replace(/^["']|["'],?$/g, '');
        const match = cleaned.match(/^([a-zA-Z0-9_.-]+)(?:[=<>~!].*)?$/);
        if (match && match[1] && !cleaned.startsWith('[')) {
          record({ name: match[1], ecosystem: 'pypi' });
        }
      }

      // Cargo.toml dependencies: crate-name = "1.0" or crate-name = { version = "1.0" }
      if (activeEcosystem === 'crates' && inCargoDeps) {
        const match = addedText.match(/^([a-zA-Z0-9_-]+)\s*=/);
        if (match && match[1]) {
          record({ name: match[1], ecosystem: 'crates' });
        }
      }

      // go.mod require line: github.com/owner/repo v1.2.3
      if (activeEcosystem === 'go') {
        const match = addedText.match(/^(?:require\s+)?([a-zA-Z0-9.-]+\/[a-zA-Z0-9._/-]+)\s+v\d/);
        if (match && match[1]) {
          record({ name: match[1], ecosystem: 'go' });
        }
      }
    }
  }

  return Array.from(seen.values()).sort((a, b) => {
    const ecoCmp = a.ecosystem.localeCompare(b.ecosystem);
    return ecoCmp !== 0 ? ecoCmp : a.name.localeCompare(b.name);
  });
}

/**
 * Scan an entire diff for AI package slopsquatting risks
 */
export function scanDiffForSlopsquatting(
  diffContent: string
): {
  passed: boolean;
  criticalCount: number;
  highCount: number;
  inspections: PackageInspectionResult[];
  summary: string;
} {
  const deps = extractAddedDependenciesFromDiff(diffContent);
  const inspections = deps.map((d) =>
    inspectPackage(d.name, d.ecosystem, { versionSpecifier: d.versionSpecifier })
  );

  const criticalCount = inspections.filter((i) => i.riskLevel === 'CRITICAL').length;
  const highCount = inspections.filter((i) => i.riskLevel === 'HIGH').length;
  const passed = criticalCount === 0 && highCount === 0;

  const summary = passed
    ? `All ${inspections.length} inspected dependencies cleared slopsquatting checks.`
    : `Detected ${criticalCount + highCount} suspicious/hallucinated packages in diff that violate enterprise supply-chain policy.`;

  return {
    passed,
    criticalCount,
    highCount,
    inspections,
    summary,
  };
}
