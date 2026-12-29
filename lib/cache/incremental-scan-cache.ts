/**
 * Content-Addressed Incremental Scan Cache (#52)
 *
 * Caches deterministic static analysis findings keyed by
 * SHA-256(filePath + contentSha256 + policyVersionHash + analyzerVersion)
 * so unchanged files skip re-analysis completely (<50ms repeat local/CI scans).
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import type { Issue } from '../../services/static-analysis';

const CACHE_SCHEMA_VERSION = '1';
const DEFAULT_MAX_ENTRIES = 5000;

interface CacheEntry {
  issues: Issue[];
  cachedAt: number;
}

interface CacheFileFormat {
  version: string;
  entries: Record<string, CacheEntry>;
}

export interface CacheStats {
  hits: number;
  misses: number;
  size: number;
}

export class IncrementalScanCache {
  private readonly cacheFilePath: string;
  private readonly maxEntries: number;
  private entries: Map<string, CacheEntry> = new Map();
  private hits = 0;
  private misses = 0;
  private dirty = false;

  constructor(options: { cacheDir?: string; maxEntries?: number } = {}) {
    const dir = options.cacheDir ?? path.join(process.cwd(), '.readylayer', 'cache');
    this.cacheFilePath = path.join(dir, 'scan-findings-v1.json');
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.load();
  }

  static computeKey(
    relativePath: string,
    content: string,
    policyVersionHash: string,
    analyzerVersion: string = '1.0.0'
  ): string {
    return createHash('sha256')
      .update(`${CACHE_SCHEMA_VERSION}:${analyzerVersion}:${policyVersionHash}:${relativePath.replace(/\\/g, '/')}:`)
      .update(content, 'utf8')
      .digest('hex');
  }

  get(key: string): Issue[] | null {
    const found = this.entries.get(key);
    if (!found) {
      this.misses += 1;
      return null;
    }
    this.hits += 1;
    // Refresh recency for LRU eviction
    this.entries.delete(key);
    this.entries.set(key, found);
    return found.issues;
  }

  set(key: string, issues: Issue[]): void {
    if (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey) {
        this.entries.delete(oldestKey);
      }
    }
    this.entries.set(key, { issues, cachedAt: Date.now() });
    this.dirty = true;
  }

  getStats(): CacheStats {
    return {
      hits: this.hits,
      misses: this.misses,
      size: this.entries.size,
    };
  }

  flush(): void {
    if (!this.dirty) return;
    try {
      fs.mkdirSync(path.dirname(this.cacheFilePath), { recursive: true });
      const payload: CacheFileFormat = {
        version: CACHE_SCHEMA_VERSION,
        entries: Object.fromEntries(this.entries.entries()),
      };
      const tmpPath = `${this.cacheFilePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(payload), 'utf8');
      fs.renameSync(tmpPath, this.cacheFilePath);
      this.dirty = false;
    } catch {
      // Cache persistence is best-effort and must never fail a governance scan
    }
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.cacheFilePath)) return;
      const raw = JSON.parse(fs.readFileSync(this.cacheFilePath, 'utf8')) as Partial<CacheFileFormat>;
      if (raw.version !== CACHE_SCHEMA_VERSION || !raw.entries || typeof raw.entries !== 'object') {
        return;
      }
      for (const [key, entry] of Object.entries(raw.entries)) {
        if (entry && Array.isArray(entry.issues)) {
          this.entries.set(key, entry);
        }
      }
    } catch {
      // Corrupt cache is safely ignored and rebuilt
      this.entries.clear();
    }
  }
}
