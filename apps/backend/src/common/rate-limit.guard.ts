import {
  type CanActivate,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  Optional,
  SetMetadata,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { RedisService } from '../redis/redis.service';
import { sanitizeErrorSummary } from './error-sanitize.util';

export const RATE_LIMIT_METADATA_KEY = 'toy_price:rate_limit';
export const RATE_LIMIT_NOW = Symbol('RATE_LIMIT_NOW');

const MAX_RATE_LIMIT_BUCKETS = 10_000;
const MIN_WINDOW_MS = 1_000;
const REDIS_RATE_LIMIT_PREFIX = 'ratelimit:';
const REDIS_FALLBACK_WARN_INTERVAL_MS = 60_000;

export interface RateLimitOptions {
  /** 限流桶前缀（按路由隔离） */
  keyPrefix: string;
  /** 窗口时长（毫秒）环境变量名 */
  windowMsEnvKey?: string;
  /** 默认窗口时长（毫秒） */
  defaultWindowMs: number;
  /** 窗口内最大请求次数环境变量名（设为 0 可关闭） */
  maxEnvKey?: string;
  /** 默认窗口内最大请求次数 */
  defaultMax: number;
}

interface RateLimitBucket {
  count: number;
  resetAtMs: number;
}

/** 为接口声明轻量级 IP 限流策略 */
export function RateLimit(options: RateLimitOptions): MethodDecorator & ClassDecorator {
  return SetMetadata(RATE_LIMIT_METADATA_KEY, options);
}

function parseNonNegativeInt(raw: string | number | undefined, fallback: number): number {
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
    return fallback;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return fallback;
  }
  return Math.trunc(parsed);
}

/**
 * 轻量级固定窗口 IP 限流守卫（基于 Express req.ip，自动适配 trust proxy 配置）
 * - Redis 可用时优先使用原子计数键（含窗口 TTL）实现跨重启/多实例共享限流
 * - Redis 显式禁用、未配置或调用异常时自动优雅降级回退至进程内存计数，不阻塞请求、不刷屏报错
 * - 超限时返回 HTTP 429 并附带 Retry-After 响应头
 * - 内存兜底内置过期清理与容量上限，防止高基数 IP 导致内存泄漏
 */
@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly logger = new Logger(RateLimitGuard.name);
  private readonly buckets = new Map<string, RateLimitBucket>();
  private readonly nowFn: () => number;
  private lastRedisFallbackWarnAtMs = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly reflector: Reflector,
    private readonly configService: ConfigService,
    @Optional() @Inject(RATE_LIMIT_NOW) nowFn?: () => number,
    @Optional() private readonly redisService?: RedisService,
  ) {
    this.nowFn = nowFn ?? (() => Date.now());
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const options = this.reflector.getAllAndOverride<RateLimitOptions | undefined>(
      RATE_LIMIT_METADATA_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!options) {
      return true;
    }

    const max = options.maxEnvKey
      ? parseNonNegativeInt(
          this.configService.get<string | number>(options.maxEnvKey),
          options.defaultMax,
        )
      : options.defaultMax;

    if (max <= 0) {
      return true;
    }

    const rawWindowMs = options.windowMsEnvKey
      ? parseNonNegativeInt(
          this.configService.get<string | number>(options.windowMsEnvKey),
          options.defaultWindowMs,
        )
      : options.defaultWindowMs;
    const windowMs = Math.max(MIN_WINDOW_MS, rawWindowMs || options.defaultWindowMs);

    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();

    const clientIp =
      (typeof req?.ip === 'string' && req.ip.trim()) || req?.socket?.remoteAddress || 'unknown';
    const key = `${options.keyPrefix}:${clientIp}`;
    const nowMs = this.nowFn();

    const canTryRedis =
      Boolean(this.redisService) &&
      typeof this.redisService?.incrementWindowCounter === 'function' &&
      (typeof this.redisService.isEnabled !== 'function' || this.redisService.isEnabled());

    if (canTryRedis) {
      try {
        const redisResult = await this.redisService!.incrementWindowCounter(
          `${REDIS_RATE_LIMIT_PREFIX}${key}`,
          windowMs,
        );
        if (redisResult) {
          if (redisResult.count > max) {
            const retryAfterSeconds = Math.max(1, Math.ceil(redisResult.ttlMs / 1000));
            res?.setHeader?.('Retry-After', String(retryAfterSeconds));
            throw new HttpException('请求过于频繁，请稍后再试', HttpStatus.TOO_MANY_REQUESTS);
          }
          return true;
        }
        this.warnRedisFallback(nowMs);
      } catch (error) {
        if (error instanceof HttpException) {
          throw error;
        }
        this.warnRedisFallback(nowMs, error);
      }
    }

    return this.checkMemoryBucket(key, max, windowMs, nowMs, res);
  }

  private checkMemoryBucket(
    key: string,
    max: number,
    windowMs: number,
    nowMs: number,
    res?: Response,
  ): boolean {
    const existing = this.buckets.get(key);
    if (!existing || nowMs >= existing.resetAtMs) {
      this.evictIfNeeded(nowMs);
      this.buckets.set(key, {
        count: 1,
        resetAtMs: nowMs + windowMs,
      });
      return true;
    }

    existing.count += 1;
    if (existing.count > max) {
      const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAtMs - nowMs) / 1000));
      res?.setHeader?.('Retry-After', String(retryAfterSeconds));
      throw new HttpException('请求过于频繁，请稍后再试', HttpStatus.TOO_MANY_REQUESTS);
    }

    return true;
  }

  private warnRedisFallback(nowMs: number, error?: unknown): void {
    if (nowMs - this.lastRedisFallbackWarnAtMs < REDIS_FALLBACK_WARN_INTERVAL_MS) {
      return;
    }
    this.lastRedisFallbackWarnAtMs = nowMs;
    const detail = error ? `: ${sanitizeErrorSummary(error)}` : '';
    this.logger.warn(`Redis 限流计数不可用，已优雅降级至进程内存计数${detail}`);
  }

  private evictIfNeeded(nowMs: number): void {
    if (this.buckets.size < MAX_RATE_LIMIT_BUCKETS) {
      return;
    }
    for (const [bucketKey, bucket] of this.buckets.entries()) {
      if (nowMs >= bucket.resetAtMs) {
        this.buckets.delete(bucketKey);
      }
    }
    while (this.buckets.size >= MAX_RATE_LIMIT_BUCKETS) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.buckets.delete(oldestKey);
    }
  }
}
