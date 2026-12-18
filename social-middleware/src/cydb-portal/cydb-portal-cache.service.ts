import { createHash } from 'crypto';
import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { PinoLogger } from 'nestjs-pino';
import { loadCydbPortalConfig } from './cydb-portal.config';

const KEY_PREFIX = 'cydb:portal:v1';

export const nonEmpty = (value: unknown[]): boolean => value.length > 0;

/**
 * Short-lived, per-user cache of ICM lookups in Redis. Callers decide what is
 * safe to store; only ids and access decisions are cached, never records,
 * files, denials or errors. A Redis problem is logged and treated as a miss,
 * so the portal keeps working without the cache.
 */
@Injectable()
export class CydbPortalCacheService implements OnModuleDestroy {
  private readonly redis?: Redis;
  private readonly ttlMs: number;
  private readonly inFlight = new Map<string, Promise<unknown>>();

  constructor(
    configService: ConfigService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(CydbPortalCacheService.name);
    this.ttlMs = loadCydbPortalConfig(configService).cacheTtlMs;
    if (this.ttlMs === 0) {
      this.logger.info('CYDB portal cache is off (CYDB_PORTAL_CACHE_TTL_MS=0)');
      return;
    }

    this.redis = new Redis({
      host: configService.get<string>('REDIS_HOST'),
      port: Number(configService.get<string>('REDIS_PORT')),
      password: configService.get<string>('REDIS_PASSWORD'),
      // Fail fast while Redis is down instead of queueing requests
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      enableReadyCheck: false,
    });
    this.redis.on('error', (error: Error) =>
      this.logger.warn({ err: error }, 'CYDB portal cache Redis error'),
    );
  }

  /** Builds a namespaced key, e.g. key('access', userContactId, contactId) */
  key(kind: string, ...parts: string[]): string {
    return [KEY_PREFIX, kind, ...parts].join(':');
  }

  /** One-way hash for identifiers that must not appear in Redis, like a BCSC ID */
  hash(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }

  /**
   * Returns the cached value, or runs load and caches its result when
   * shouldCache accepts it. If load throws nothing is cached. Concurrent
   * calls for the same key share one load.
   */
  async remember<T>(
    key: string,
    load: () => Promise<T>,
    shouldCache: (value: T) => boolean = (value) =>
      value !== undefined && value !== null,
  ): Promise<T> {
    if (!this.redis) {
      return load();
    }

    const pending = this.inFlight.get(key);
    if (pending) {
      return pending as Promise<T>;
    }

    const request = this.readThrough(key, load, shouldCache).finally(() =>
      this.inFlight.delete(key),
    );
    this.inFlight.set(key, request);
    return request;
  }

  /** Removes everything cached for the user (keys ending in their contact id) */
  async invalidateUser(userContactId: string): Promise<void> {
    if (!this.redis) return;
    try {
      for (const pattern of [
        `${KEY_PREFIX}:*:${userContactId}`,
        `${KEY_PREFIX}:*:${userContactId}:*`,
      ]) {
        const keys: string[] = [];
        for await (const batch of this.redis.scanStream({
          match: pattern,
          count: 100,
        }) as AsyncIterable<string[]>) {
          keys.push(...batch);
        }
        if (keys.length > 0) {
          await this.redis.del(...keys);
        }
      }
    } catch (error) {
      this.logger.warn({ err: error }, 'CYDB portal cache invalidation failed');
    }
  }

  onModuleDestroy(): void {
    this.redis?.disconnect();
  }

  private async readThrough<T>(
    key: string,
    load: () => Promise<T>,
    shouldCache: (value: T) => boolean,
  ): Promise<T> {
    const hit = await this.read<T>(key);
    if (hit !== undefined) {
      return hit.value;
    }

    const value = await load();
    if (shouldCache(value)) {
      await this.write(key, value);
    }
    return value;
  }

  private async read<T>(key: string): Promise<{ value: T } | undefined> {
    try {
      const raw = await this.redis!.get(key);
      return raw === null ? undefined : (JSON.parse(raw) as { value: T });
    } catch (error) {
      this.logger.warn({ err: error }, 'CYDB portal cache read failed');
      return undefined;
    }
  }

  private async write(key: string, value: unknown): Promise<void> {
    try {
      await this.redis!.set(key, JSON.stringify({ value }), 'PX', this.ttlMs);
    } catch (error) {
      this.logger.warn({ err: error }, 'CYDB portal cache write failed');
    }
  }
}
