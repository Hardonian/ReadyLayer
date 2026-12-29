/**
 * Webhook Replay Protection Service
 *
 * Prevents replay attacks by tracking recently seen webhook signatures/nonces.
 * Uses Redis with TTL for distributed state, falls back to bounded in-memory cache.
 *
 * Security model:
 * - Each webhook timestamp must fall within the allowed replay window (<= 300s old, <= 30s future skew)
 * - Nonces are cryptographically random (crypto.randomBytes)
 * - Cache keys hash the full signature + nonce using SHA-256 (no truncation collisions)
 * - Reject requests if signature/nonce was seen within TTL window
 */

import { createHash, createHmac, randomBytes } from 'crypto';
import { createClient, RedisClientType } from 'redis';
import { logger } from '@/observability/logging';

const WEBHOOK_REPLAY_TTL_SECONDS = 300;
const WEBHOOK_FUTURE_SKEW_TOLERANCE_MS = 30_000;
const WEBHOOK_REPLAY_CACHE_KEY = 'readylayer:webhook:replay';
const MAX_MEMORY_ENTRIES = 10_000;

interface ReplayCacheEntry {
  seenAt: number;
  nonce: string;
}

class WebhookReplayProtection {
  private redisClient: RedisClientType | null = null;
  private memoryCache: Map<string, ReplayCacheEntry> = new Map();
  private useRedis = false;
  private initialized = false;

  constructor() {
    void this.initialize();
  }

  private async initialize(): Promise<void> {
    if (this.initialized) return;

    const redisUrl = process.env.REDIS_URL;

    if (redisUrl) {
      try {
        this.redisClient = createClient({ url: redisUrl });

        this.redisClient.on('error', (err: Error) => {
          logger.warn({ err }, 'Redis connection error for replay protection, falling back to memory');
          this.useRedis = false;
        });

        this.redisClient.on('connect', () => {
          logger.info('Redis connected for webhook replay protection');
          this.useRedis = true;
        });

        await this.redisClient.connect();
        await this.redisClient.ping();
        this.useRedis = true;
      } catch (error) {
        logger.warn({ error }, 'Failed to connect Redis for replay protection, using memory only');
        this.useRedis = false;
      }
    }

    this.initialized = true;
  }

  generateNonce(): string {
    const timestamp = Date.now().toString();
    const random = randomBytes(16).toString('hex');
    return `${timestamp}:${random}`;
  }

  generateSignature(payload: string, timestamp: string, nonce: string, secret: string): string {
    const payloadToSign = `${timestamp}.${nonce}.${payload}`;
    return createHmac('sha256', secret)
      .update(payloadToSign, 'utf8')
      .digest('hex');
  }

  private getCacheKey(provider: string, signature: string): string {
    const digest = createHash('sha256').update(`${provider}:${signature}`, 'utf8').digest('hex');
    return `${WEBHOOK_REPLAY_CACHE_KEY}:${provider}:${digest}`;
  }

  async isReplay(
    provider: string,
    signature: string,
    timestamp: number,
    nonce: string
  ): Promise<boolean> {
    await this.initialize();

    const now = Date.now();
    // Normalize seconds-based unix timestamps to milliseconds
    const normalizedTs = timestamp < 1e11 ? timestamp * 1000 : timestamp;
    const timestampAge = now - normalizedTs;

    if (timestampAge > WEBHOOK_REPLAY_TTL_SECONDS * 1000) {
      logger.warn(
        { provider, timestampAge },
        'Webhook timestamp is too old, treating as potential replay'
      );
      return true;
    }

    if (timestampAge < -WEBHOOK_FUTURE_SKEW_TOLERANCE_MS) {
      logger.warn({ provider, timestampAge }, 'Webhook timestamp is too far in the future');
      return true;
    }

    const cacheKey = this.getCacheKey(provider, signature);

    if (this.useRedis && this.redisClient) {
      try {
        const existing = await this.redisClient.get(cacheKey);
        if (existing) {
          const parsed = JSON.parse(existing) as ReplayCacheEntry;
          if (parsed.nonce === nonce) {
            logger.warn({ provider }, 'Webhook replay detected (Redis)');
            return true;
          }
        }

        await this.redisClient.setEx(
          cacheKey,
          WEBHOOK_REPLAY_TTL_SECONDS,
          JSON.stringify({ seenAt: now, nonce } satisfies ReplayCacheEntry)
        );

        return false;
      } catch (error) {
        logger.warn({ error }, 'Redis error during replay check, falling back to memory');
        this.useRedis = false;
      }
    }

    const existing = this.memoryCache.get(cacheKey);
    if (existing) {
      if (now - existing.seenAt <= WEBHOOK_REPLAY_TTL_SECONDS * 1000 && existing.nonce === nonce) {
        logger.warn({ provider }, 'Webhook replay detected (memory)');
        return true;
      }
    }

    if (this.memoryCache.size >= MAX_MEMORY_ENTRIES) {
      this.cleanupMemoryCache();
      if (this.memoryCache.size >= MAX_MEMORY_ENTRIES) {
        const oldestKey = this.memoryCache.keys().next().value;
        if (oldestKey) {
          this.memoryCache.delete(oldestKey);
        }
      }
    }

    this.memoryCache.set(cacheKey, { seenAt: now, nonce });
    this.cleanupMemoryCache();

    return false;
  }

  private cleanupMemoryCache(): void {
    const now = Date.now();
    const ttlMs = WEBHOOK_REPLAY_TTL_SECONDS * 1000;

    for (const [key, entry] of this.memoryCache.entries()) {
      if (now - entry.seenAt > ttlMs) {
        this.memoryCache.delete(key);
      }
    }
  }

  async clearReplayCache(provider: string, signature: string): Promise<void> {
    await this.initialize();

    const cacheKey = this.getCacheKey(provider, signature);

    if (this.useRedis && this.redisClient) {
      try {
        await this.redisClient.del(cacheKey);
      } catch (error) {
        logger.warn({ error }, 'Failed to clear replay cache in Redis');
      }
    }

    this.memoryCache.delete(cacheKey);
  }

  async clearAllReplayCache(): Promise<void> {
    await this.initialize();

    if (this.useRedis && this.redisClient) {
      try {
        const keys = await this.redisClient.keys(`${WEBHOOK_REPLAY_CACHE_KEY}:*`);
        if (keys.length > 0) {
          await this.redisClient.del(keys);
        }
      } catch (error) {
        logger.warn({ error }, 'Failed to clear all replay cache in Redis');
      }
    }

    this.memoryCache.clear();
  }

  async disconnect(): Promise<void> {
    if (this.redisClient) {
      await this.redisClient.quit();
      this.redisClient = null;
      this.useRedis = false;
    }
  }
}

export const webhookReplayProtection = new WebhookReplayProtection();

export function validateWebhookTimestamp(timestamp: string): number {
  if (!/^\d{10,13}$/.test(timestamp.trim())) {
    throw new Error('Invalid timestamp format');
  }
  const ts = Number.parseInt(timestamp.trim(), 10);

  if (!Number.isFinite(ts) || ts <= 0) {
    throw new Error('Invalid timestamp format');
  }

  return ts;
}

export function validateWebhookNonce(nonce: string): string {
  if (!nonce || typeof nonce !== 'string') {
    throw new Error('Invalid nonce format');
  }

  if (nonce.length < 10) {
    throw new Error('Nonce is too short');
  }

  if (nonce.length > 100) {
    throw new Error('Nonce is too long');
  }

  const parts = nonce.split(':');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error('Invalid nonce format (must be timestamp:random)');
  }

  return nonce;
}
