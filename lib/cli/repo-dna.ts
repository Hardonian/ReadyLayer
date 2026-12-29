/**
 * Zero-Config Repo DNA Auto-Profiler (#11)
 *
 * Inspects a repository in milliseconds to identify languages, frameworks,
 * lockfiles, test runners, CI systems, database/RLS layers, and recommends
 * tailored ReadyLayer starter policy packs.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { StarterPackId } from '../policy/starter-packs';

export interface RepoDnaProfile {
  rootDir: string;
  languages: string[];
  frameworks: string[];
  packageManagers: string[];
  lockfiles: string[];
  testRunners: string[];
  ciProviders: string[];
  hasDatabaseMigrations: boolean;
  hasSupabaseRls: boolean;
  hasAgentInstructions: boolean;
  recommendedPacks: StarterPackId[];
}

function readPackageJson(rootDir: string): {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
} | null {
  const pkgPath = path.join(rootDir, 'package.json');
  if (!fs.existsSync(pkgPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
  } catch {
    return null;
  }
}

export function profileRepositoryDna(rootDir: string): RepoDnaProfile {
  const exists = (rel: string): boolean => fs.existsSync(path.join(rootDir, rel));

  const languages = new Set<string>();
  const frameworks = new Set<string>();
  const packageManagers = new Set<string>();
  const lockfiles: string[] = [];
  const testRunners = new Set<string>();
  const ciProviders = new Set<string>();

  const pkg = readPackageJson(rootDir);
  const allDeps = new Set<string>([
    ...Object.keys(pkg?.dependencies ?? {}),
    ...Object.keys(pkg?.devDependencies ?? {}),
  ]);

  if (pkg) {
    languages.add(exists('tsconfig.json') ? 'TypeScript' : 'JavaScript');
    if (allDeps.has('next')) frameworks.add('Next.js');
    if (allDeps.has('react')) frameworks.add('React');
    if (allDeps.has('express')) frameworks.add('Express');
    if (allDeps.has('fastify')) frameworks.add('Fastify');
    if (allDeps.has('vitest')) testRunners.add('Vitest');
    if (allDeps.has('jest')) testRunners.add('Jest');
    if (allDeps.has('@playwright/test') || allDeps.has('playwright')) testRunners.add('Playwright');
  }

  if (exists('pyproject.toml') || exists('requirements.txt')) {
    languages.add('Python');
    if (exists('pyproject.toml')) {
      const pyText = fs.readFileSync(path.join(rootDir, 'pyproject.toml'), 'utf8');
      if (/fastapi/i.test(pyText)) frameworks.add('FastAPI');
      if (/django/i.test(pyText)) frameworks.add('Django');
      if (/pytest/i.test(pyText)) testRunners.add('pytest');
    }
  }
  if (exists('Cargo.toml')) {
    languages.add('Rust');
    testRunners.add('cargo test');
  }
  if (exists('go.mod')) {
    languages.add('Go');
    testRunners.add('go test');
  }

  const lockChecks: Array<[string, string]> = [
    ['package-lock.json', 'npm'],
    ['pnpm-lock.yaml', 'pnpm'],
    ['yarn.lock', 'yarn'],
    ['bun.lockb', 'bun'],
    ['poetry.lock', 'poetry'],
    ['uv.lock', 'uv'],
    ['Cargo.lock', 'cargo'],
    ['go.sum', 'go'],
  ];
  for (const [file, manager] of lockChecks) {
    if (exists(file)) {
      lockfiles.push(file);
      packageManagers.add(manager);
    }
  }

  if (exists('.github/workflows')) ciProviders.add('GitHub Actions');
  if (exists('.gitlab-ci.yml')) ciProviders.add('GitLab CI');
  if (exists('bitbucket-pipelines.yml')) ciProviders.add('Bitbucket Pipelines');

  const hasDatabaseMigrations =
    exists('prisma/schema.prisma') || exists('prisma/migrations') || exists('supabase/migrations');
  const hasSupabaseRls = exists('supabase/migrations');
  const hasAgentInstructions =
    exists('AGENTS.md') ||
    exists('CLAUDE.md') ||
    exists('.cursorrules') ||
    exists('.mcp.json');

  const recommendedPacks = new Set<StarterPackId>(['ai-slop-shield', 'soc2-baseline']);
  if (frameworks.has('Next.js')) recommendedPacks.add('nextjs-strict');
  if (hasDatabaseMigrations || allDeps.has('stripe')) {
    recommendedPacks.add('fintech-dual-custody');
  }

  return {
    rootDir: path.resolve(rootDir),
    languages: Array.from(languages).sort(),
    frameworks: Array.from(frameworks).sort(),
    packageManagers: Array.from(packageManagers).sort(),
    lockfiles: lockfiles.sort(),
    testRunners: Array.from(testRunners).sort(),
    ciProviders: Array.from(ciProviders).sort(),
    hasDatabaseMigrations,
    hasSupabaseRls,
    hasAgentInstructions,
    recommendedPacks: Array.from(recommendedPacks).sort() as StarterPackId[],
  };
}
