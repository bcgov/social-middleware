import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

@Injectable()
export class TokenBlacklistService implements OnModuleDestroy {
  private readonly redis: Redis;
  constructor(private readonly configService: ConfigService) {
    this.redis = new Redis({
      host: this.configService.get<string>('REDIS_HOST'),
      port: Number(this.configService.get<string>('REDIS_PORT')),
      password: this.configService.get<string>('REDIS_PASSWORD'),
      maxRetriesPerRequest: 3,
      enableReadyCheck: false,
    });
  }

  async blacklist(jti: string, expSeconds: number): Promise<void> {
    // Store with TTL matching the token's remaining lifetime
    await this.redis.set(`blacklist:${jti}`, '1', 'EX', expSeconds);
  }

  /**
   * Atomically blacklist a token only if it is not already blacklisted.
   * Returns true when inserted, or false if an entry already exists; an
   * existing entry's TTL is not extended. Useful for single-use tokens.
   */
  async blacklistOnce(jti: string, expSeconds: number): Promise<boolean> {
    const result = await this.redis.set(
      `blacklist:${jti}`,
      '1',
      'EX',
      expSeconds,
      'NX',
    );
    return result === 'OK';
  }

  async isBlacklisted(jti: string): Promise<boolean> {
    const result = await this.redis.get(`blacklist:${jti}`);
    return result !== null;
  }

  onModuleDestroy(): void {
    this.redis.disconnect();
  }
}
