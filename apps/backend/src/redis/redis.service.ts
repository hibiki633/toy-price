import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { sanitizeErrorSummary } from '../common/error-sanitize.util';
import { parseBooleanEnv, parsePortEnv } from '../common/runtime-config.util';

/** Redis 缓存服务（支持显式禁用与异常时优雅降级） */
@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private client: Redis | null;

  constructor(private readonly configService: ConfigService) {
    const enabled = parseBooleanEnv(this.configService.get<string>('REDIS_ENABLED'), true);
    const host = (this.configService.get<string>('REDIS_HOST') ?? '').trim();

    if (!enabled || !host) {
      this.client = null;
      return;
    }

    const port = parsePortEnv(this.configService.get<string | number>('REDIS_PORT'), 6379);
    const password = this.configService.get<string>('REDIS_PASSWORD', '');

    this.client = new Redis({
      host,
      port,
      ...(password ? { password } : {}),
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    });

    this.client.on('error', (err: Error) => {
      this.logger.warn(`Redis connection error: ${sanitizeErrorSummary(err)}`);
    });
  }

  /** 当前是否启用了 Redis 客户端 */
  isEnabled(): boolean {
    return this.client !== null;
  }

  async onModuleInit(): Promise<void> {
    if (!this.client) {
      this.logger.log(
        'Redis is disabled (REDIS_ENABLED=false or empty REDIS_HOST); using DB-only mode',
      );
      return;
    }
    await this.client.connect().catch((err: Error) => {
      this.logger.warn(
        `Redis initial connect failed, falling back to DB: ${sanitizeErrorSummary(err)}`,
      );
    });
  }

  async getJson<T>(key: string): Promise<T | null> {
    if (!this.client) return null;
    try {
      const raw = await this.client.get(key);
      if (!raw) return null;
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  async setJson(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    if (!this.client) return;
    try {
      await this.client.set(key, JSON.stringify(value), 'EX', ttlSeconds);
    } catch {
      // 缓存写入失败不阻塞主流程
    }
  }

  async del(key: string): Promise<void> {
    if (!this.client) return;
    try {
      await this.client.del(key);
    } catch {
      // 忽略缓存清理异常
    }
  }

  /**
   * 固定窗口原子递增计数器（首次创建或无 TTL 时原子设置 PEXPIRE，后续递增不重置窗口）
   * - Redis 显式禁用、未连接或调用异常时返回 null，由调用方优雅降级至进程内存
   */
  async incrementWindowCounter(
    key: string,
    windowMs: number,
  ): Promise<{ count: number; ttlMs: number } | null> {
    if (!this.client) return null;
    try {
      const safeWindowMs = Math.max(1, Math.trunc(windowMs));
      const script =
        'local c = redis.call("INCR", KEYS[1]) local t = redis.call("PTTL", KEYS[1]) if c == 1 or t < 0 then redis.call("PEXPIRE", KEYS[1], ARGV[1]) t = tonumber(ARGV[1]) end return { c, t }';
      const result = await this.client.eval(script, 1, key, String(safeWindowMs));
      if (!Array.isArray(result) || result.length < 2) {
        return null;
      }
      const count = Number(result[0]);
      const ttlMs = Number(result[1]);
      if (!Number.isFinite(count) || count <= 0) {
        return null;
      }
      return {
        count: Math.trunc(count),
        ttlMs: Number.isFinite(ttlMs) && ttlMs > 0 ? Math.trunc(ttlMs) : safeWindowMs,
      };
    } catch {
      return null;
    }
  }

  /**
   * 滑动 TTL 原子递增计数器（每次递增刷新 EXPIRE，适用于连续 not_found 等状态累计）
   * - Redis 显式禁用、未连接或调用异常时返回 null，由调用方优雅降级至进程内存
   */
  async incrementSlidingCounter(key: string, ttlSeconds: number): Promise<number | null> {
    if (!this.client) return null;
    try {
      const safeTtl = Math.max(1, Math.trunc(ttlSeconds));
      const script =
        'local c = redis.call("INCR", KEYS[1]) redis.call("EXPIRE", KEYS[1], ARGV[1]) return c';
      const result = await this.client.eval(script, 1, key, String(safeTtl));
      const count = Number(result);
      if (!Number.isFinite(count) || count <= 0) {
        return null;
      }
      return Math.trunc(count);
    } catch {
      return null;
    }
  }

  /** 按前缀批量删除缓存（使用 SCAN 避免阻塞 Redis） */
  async delByPrefix(prefix: string): Promise<number> {
    if (!this.client) return 0;
    try {
      let cursor = '0';
      let deleted = 0;
      do {
        const [nextCursor, keys] = await this.client.scan(
          cursor,
          'MATCH',
          `${prefix}*`,
          'COUNT',
          100,
        );
        cursor = nextCursor;
        if (keys.length > 0) {
          deleted += await this.client.del(...keys);
        }
      } while (cursor !== '0');
      return deleted;
    } catch {
      return 0;
    }
  }

  /** 获取短期分布式锁；Redis 显式禁用或不可用时返回 true 以允许单机进程内锁兜底 */
  async acquireLock(key: string, token: string, ttlSeconds: number): Promise<boolean> {
    if (!this.client) return true;
    try {
      const result = await this.client.set(key, token, 'EX', ttlSeconds, 'NX');
      return result === 'OK';
    } catch {
      return true;
    }
  }

  /** 仅在当前持有者仍持有锁时续期分布式锁（CAS 语义，禁用、不匹配或异常时返回 false） */
  async renewLock(key: string, token: string, ttlSeconds: number): Promise<boolean> {
    if (!this.client) return false;
    try {
      const safeTtl = Math.max(1, Math.trunc(ttlSeconds));
      const script =
        'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("expire", KEYS[1], ARGV[2]) else return 0 end';
      const result = await this.client.eval(script, 1, key, token, String(safeTtl));
      return Number(result) === 1;
    } catch {
      return false;
    }
  }

  /** 仅释放当前持有者对应的分布式锁 */
  async releaseLock(key: string, token: string): Promise<void> {
    if (!this.client) return;
    try {
      const script =
        'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end';
      await this.client.eval(script, 1, key, token);
    } catch {
      // 忽略锁释放异常，交由 TTL 自动过期
    }
  }

  async ping(): Promise<boolean> {
    if (!this.client) return false;
    try {
      const result = await this.client.ping();
      return result === 'PONG';
    } catch {
      return false;
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (!this.client) return;
    if (this.client.status !== 'end') {
      await this.client.quit().catch(() => {
        this.client?.disconnect();
      });
    }
  }
}
