import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DEFAULT_JPY_TO_CNY_RATE } from '@toy-price/shared';
import { sanitizeErrorSummary } from '../common/error-sanitize.util';
import { RedisService } from '../redis/redis.service';

export const FX_JPY_CNY_CACHE_KEY = 'fx:rate:JPY:CNY';
export const FX_JPY_CNY_LAST_KNOWN_KEY = 'fx:rate:JPY:CNY:last_known';
export const FX_CACHE_TTL_SECONDS = 86_400;
export const FX_LAST_KNOWN_TTL_SECONDS = 30 * 86_400;

const DEFAULT_FX_API_URL = 'https://open.er-api.com/v6/latest/JPY';
const DEFAULT_FX_TIMEOUT_MS = 5_000;
const DEGRADED_MEMORY_CACHE_TTL_MS = 60_000;
const MIN_VALID_JPY_TO_CNY_RATE = 0.01;
const MAX_VALID_JPY_TO_CNY_RATE = 0.2;

export type FxRateSource = 'env' | 'cache' | 'live' | 'stale_cache' | 'fallback';

export interface FxRateResult {
  base: 'JPY';
  quote: 'CNY';
  rate: number;
  source: FxRateSource;
  updatedAt: string;
}

interface CachedFxPayload {
  rate: number;
  updatedAt: string;
  expiresAtMs?: number;
}

interface MemoryFxCache {
  rate: number;
  source: 'cache' | 'stale_cache' | 'fallback';
  updatedAt: string;
  expiresAtMs: number;
}

function isValidJpyToCnyRate(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value > MIN_VALID_JPY_TO_CNY_RATE &&
    value < MAX_VALID_JPY_TO_CNY_RATE
  );
}

function isValidCachedPayload(value: unknown): value is CachedFxPayload {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return isValidJpyToCnyRate(candidate['rate']) && typeof candidate['updatedAt'] === 'string';
}

/**
 * 动态日元兑人民币汇率服务
 * 优先级：环境变量覆盖 -> 内存/Redis 24h 缓存 -> 实时接口（进程内 singleflight） -> Redis 30d 备份 -> 静态兜底
 */
@Injectable()
export class FxService {
  private readonly logger = new Logger(FxService.name);
  private memoryCache: MemoryFxCache | null = null;
  private inflightLiveRequest: Promise<FxRateResult> | null = null;

  constructor(
    private readonly configService: ConfigService,
    private readonly redisService: RedisService,
  ) {}

  async getJpyToCnyRate(): Promise<FxRateResult> {
    // 1. 环境变量显式覆盖
    const envRate = this.readEnvOverrideRate();
    if (envRate !== null) {
      return {
        base: 'JPY',
        quote: 'CNY',
        rate: envRate,
        source: 'env',
        updatedAt: new Date().toISOString(),
      };
    }

    // 2. 进程内存缓存
    const nowMs = Date.now();
    if (
      this.memoryCache &&
      this.memoryCache.expiresAtMs > nowMs &&
      isValidJpyToCnyRate(this.memoryCache.rate)
    ) {
      return {
        base: 'JPY',
        quote: 'CNY',
        rate: this.memoryCache.rate,
        source: this.memoryCache.source,
        updatedAt: this.memoryCache.updatedAt,
      };
    }

    // 3. Redis 24h 缓存
    const cached = await this.safeRedisGetJson(FX_JPY_CNY_CACHE_KEY);
    if (isValidCachedPayload(cached)) {
      const expiresAtMs =
        typeof cached.expiresAtMs === 'number' &&
        Number.isFinite(cached.expiresAtMs) &&
        cached.expiresAtMs > nowMs
          ? Math.min(cached.expiresAtMs, nowMs + FX_CACHE_TTL_SECONDS * 1000)
          : nowMs + FX_CACHE_TTL_SECONDS * 1000;
      this.memoryCache = {
        rate: cached.rate,
        source: 'cache',
        updatedAt: cached.updatedAt,
        expiresAtMs,
      };
      return {
        base: 'JPY',
        quote: 'CNY',
        rate: cached.rate,
        source: 'cache',
        updatedAt: cached.updatedAt,
      };
    }

    // 4. 实时拉取（带进程内 singleflight 防并发穿透）
    if (this.inflightLiveRequest) {
      return this.inflightLiveRequest;
    }

    const requestPromise = this.fetchLiveOrFallback().finally(() => {
      this.inflightLiveRequest = null;
    });
    this.inflightLiveRequest = requestPromise;
    return requestPromise;
  }

  private readEnvOverrideRate(): number | null {
    const raw = this.configService.get<string | number>('FX_JPY_TO_CNY_RATE');
    if (raw === undefined || raw === null) return null;
    const trimmed = String(raw).trim();
    if (!trimmed) return null;

    const parsed = Number(trimmed);
    if (isValidJpyToCnyRate(parsed)) {
      return parsed;
    }

    this.logger.warn(
      `忽略非法 FX_JPY_TO_CNY_RATE 配置: "${trimmed}"（要求位于 (0.01, 0.2) 区间内）`,
    );
    return null;
  }

  private getApiUrl(): string {
    const configured = this.configService.get<string>('FX_API_URL')?.trim();
    return configured || DEFAULT_FX_API_URL;
  }

  private getTimeoutMs(): number {
    const raw = this.configService.get<string | number>('FX_TIMEOUT_MS');
    if (raw === undefined || raw === null || String(raw).trim() === '') {
      return DEFAULT_FX_TIMEOUT_MS;
    }
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : DEFAULT_FX_TIMEOUT_MS;
  }

  private async fetchLiveOrFallback(): Promise<FxRateResult> {
    const apiUrl = this.getApiUrl();
    const timeoutMs = this.getTimeoutMs();

    try {
      const response = await fetch(apiUrl, {
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const payload = (await response.json()) as {
        rates?: Record<string, unknown>;
      };
      const rate = payload?.rates?.['CNY'];
      if (!isValidJpyToCnyRate(rate)) {
        throw new Error(`Invalid CNY rate in response: ${String(rate)}`);
      }

      const updatedAt = new Date().toISOString();
      const expiresAtMs = Date.now() + FX_CACHE_TTL_SECONDS * 1000;
      const cachePayload: CachedFxPayload = {
        rate,
        updatedAt,
        expiresAtMs,
      };

      this.memoryCache = { rate, source: 'cache', updatedAt, expiresAtMs };

      await Promise.all([
        this.redisService.setJson(FX_JPY_CNY_CACHE_KEY, cachePayload, FX_CACHE_TTL_SECONDS),
        this.redisService.setJson(
          FX_JPY_CNY_LAST_KNOWN_KEY,
          { rate, updatedAt },
          FX_LAST_KNOWN_TTL_SECONDS,
        ),
      ]);

      return {
        base: 'JPY',
        quote: 'CNY',
        rate,
        source: 'live',
        updatedAt,
      };
    } catch (error) {
      const reason = sanitizeErrorSummary(error);
      this.logger.warn(`实时日元汇率拉取失败，尝试降级: ${reason}`);
    }

    // 5. 降级读取上次真实汇率备份（短时写入进程缓存，防止外部接口故障期间反复穿透）
    const lastKnown = await this.safeRedisGetJson(FX_JPY_CNY_LAST_KNOWN_KEY);
    if (isValidCachedPayload(lastKnown)) {
      this.memoryCache = {
        rate: lastKnown.rate,
        source: 'stale_cache',
        updatedAt: lastKnown.updatedAt,
        expiresAtMs: Date.now() + DEGRADED_MEMORY_CACHE_TTL_MS,
      };
      return {
        base: 'JPY',
        quote: 'CNY',
        rate: lastKnown.rate,
        source: 'stale_cache',
        updatedAt: lastKnown.updatedAt,
      };
    }

    // 6. 最终回退默认汇率（短时写入进程缓存，避免持续超时堆积）
    const fallbackUpdatedAt = new Date().toISOString();
    this.memoryCache = {
      rate: DEFAULT_JPY_TO_CNY_RATE,
      source: 'fallback',
      updatedAt: fallbackUpdatedAt,
      expiresAtMs: Date.now() + DEGRADED_MEMORY_CACHE_TTL_MS,
    };
    return {
      base: 'JPY',
      quote: 'CNY',
      rate: DEFAULT_JPY_TO_CNY_RATE,
      source: 'fallback',
      updatedAt: fallbackUpdatedAt,
    };
  }

  private async safeRedisGetJson(key: string): Promise<unknown> {
    try {
      return await this.redisService.getJson<unknown>(key);
    } catch (error) {
      const reason = sanitizeErrorSummary(error);
      this.logger.warn(`读取 Redis 汇率缓存失败 key=${key}: ${reason}`);
      return null;
    }
  }
}
