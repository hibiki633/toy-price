import {
  type CanActivate,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Optional,
  SetMetadata,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';

export const RATE_LIMIT_METADATA_KEY = 'toy_price:rate_limit';
export const RATE_LIMIT_NOW = Symbol('RATE_LIMIT_NOW');

const MAX_RATE_LIMIT_BUCKETS = 10_000;
const MIN_WINDOW_MS = 1_000;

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
 * 轻量级进程内固定窗口限流守卫（基于 Express req.ip，自动适配 trust proxy 配置）
 * - 超限时返回 HTTP 429 并附带 Retry-After 响应头
 * - 内置过期清理与容量上限，防止高基数 IP 导致内存泄漏
 */
@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly buckets = new Map<string, RateLimitBucket>();
  private readonly nowFn: () => number;

  constructor(
    private readonly reflector: Reflector,
    private readonly configService: ConfigService,
    @Optional() @Inject(RATE_LIMIT_NOW) nowFn?: () => number,
  ) {
    this.nowFn = nowFn ?? (() => Date.now());
  }

  canActivate(context: ExecutionContext): boolean {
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
