import { randomUUID } from 'node:crypto';
import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CurrencyCode } from '@toy-price/api-types';
import { convertToCnyCents, DEFAULT_JPY_TO_CNY_RATE } from '@toy-price/shared';
import { sanitizeErrorSummary } from '../common/error-sanitize.util';
import { parseBooleanEnv } from '../common/runtime-config.util';
import { normalizeSnapshotDate } from '../common/snapshot-date.util';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';

export const FX_RUNTIME_OPTIONS = Symbol('FX_RUNTIME_OPTIONS');

export const FX_JPY_CNY_CACHE_KEY = 'fx:rate:JPY:CNY';
export const FX_JPY_CNY_LAST_KNOWN_KEY = 'fx:rate:JPY:CNY:last_known';
export const FX_OFFICIAL_PRICE_LAST_SYNCED_DATE_KEY = 'fx:official_price:last_synced_date';
export const FX_OFFICIAL_PRICE_SYNC_LOCK_KEY = 'fx:official_price:sync:lock';

export const FX_CACHE_TTL_SECONDS = 86_400;
export const FX_LAST_KNOWN_TTL_SECONDS = 30 * 86_400;
export const FX_LAST_SYNCED_DATE_TTL_SECONDS = 30 * 86_400;
export const FX_SYNC_LOCK_TTL_SECONDS = 120;

export const DEFAULT_FX_PRIMARY_API_URL = 'https://open.er-api.com/v6/latest/JPY';
export const DEFAULT_FX_FALLBACK_API_URL = 'https://api.frankfurter.app/latest?from=JPY&to=CNY';
export const FX_MIN_SAFE_JPY_TO_CNY_RATE = 0.035;
export const FX_MAX_SAFE_JPY_TO_CNY_RATE = 0.065;

const DEFAULT_FX_TIMEOUT_MS = 5_000;
const DEGRADED_MEMORY_CACHE_TTL_MS = 60_000;
const DEGRADED_DAILY_SYNC_COOLDOWN_MS = 10 * 60 * 1000;
const ASIA_SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAILY_SYNC_BEIJING_HOUR = 10;
const DAILY_SYNC_BEIJING_MINUTE = 0;
const SEARCH_CACHE_PREFIX = 'products:search:';
const DB_UPDATE_BATCH_SIZE = 50;

export type FxRateSource = 'env' | 'cache' | 'live' | 'stale_cache' | 'fallback';

export interface FxRateResult {
  base: 'JPY';
  quote: 'CNY';
  rate: number;
  source: FxRateSource;
  provider?: string;
  updatedAt: string;
}

export interface FxRuntimeOptions {
  now?: () => Date | number;
  disableAutoSchedule?: boolean;
}

export interface GetJpyToCnyRateOptions {
  /** 为 true 时跳过内存与 Redis 24h 缓存，直接拉取实时主备源（仍优先尊重 env 覆盖） */
  forceRefresh?: boolean;
}

export interface RefreshOfficialPricesOptions {
  trigger?: string;
  /** 为 true 时忽略今日已同步标记，强制重新拉取并重算 */
  force?: boolean;
  /** 为 true 时仅计算不落库 */
  dryRun?: boolean;
  /** 可选外部指定汇率（仍强制受 [0.035, 0.065] 区间熔断护栏约束） */
  rateOverride?: number;
}

export interface OfficialPriceRefreshResult {
  trigger: string;
  date: string;
  dryRun: boolean;
  skipped: boolean;
  reason?: string;
  circuitBroken: boolean;
  rate: number;
  source: FxRateSource;
  provider?: string;
  totalJpyProducts: number;
  changedCount: number;
  updatedCount: number;
  unchangedCount: number;
}

interface CachedFxPayload {
  rate: number;
  updatedAt: string;
  provider?: string;
  expiresAtMs?: number;
}

interface MemoryFxCache {
  rate: number;
  source: 'cache' | 'stale_cache' | 'fallback';
  provider?: string;
  updatedAt: string;
  expiresAtMs: number;
}

interface LastSyncedDateRecord {
  date: string;
  rate: number;
  source: FxRateSource;
  provider?: string;
  updatedCount: number;
  updatedAt: string;
}

/**
 * 强校验日元兑人民币汇率是否处于安全区间 [0.035, 0.065]（区间熔断护栏）
 */
export function isValidJpyToCnyRate(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= FX_MIN_SAFE_JPY_TO_CNY_RATE &&
    value <= FX_MAX_SAFE_JPY_TO_CNY_RATE
  );
}

/**
 * 计算当前时刻距离下一个北京时间 targetHour:targetMinute（默认 10:00）的毫秒延迟
 */
export function computeDelayUntilNextBeijingTimeMs(
  now: Date = new Date(),
  targetHour = DAILY_SYNC_BEIJING_HOUR,
  targetMinute = DAILY_SYNC_BEIJING_MINUTE,
): number {
  const shanghaiNowMs = now.getTime() + ASIA_SHANGHAI_OFFSET_MS;
  const shanghaiNow = new Date(shanghaiNowMs);
  const year = shanghaiNow.getUTCFullYear();
  const month = shanghaiNow.getUTCMonth();
  const day = shanghaiNow.getUTCDate();

  let targetShanghaiMs = Date.UTC(year, month, day, targetHour, targetMinute, 0, 0);
  if (targetShanghaiMs <= shanghaiNowMs) {
    targetShanghaiMs = Date.UTC(year, month, day + 1, targetHour, targetMinute, 0, 0);
  }
  return Math.max(1_000, targetShanghaiMs - shanghaiNowMs);
}

function extractProviderLabel(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function extractCnyRateFromPayload(payload: unknown): unknown {
  if (!payload || typeof payload !== 'object') return undefined;
  const record = payload as Record<string, unknown>;
  const rates = record['rates'];
  if (rates && typeof rates === 'object') {
    const cny = (rates as Record<string, unknown>)['CNY'];
    if (cny !== undefined) return cny;
  }
  const conversionRates = record['conversion_rates'];
  if (conversionRates && typeof conversionRates === 'object') {
    return (conversionRates as Record<string, unknown>)['CNY'];
  }
  return undefined;
}

function isValidCachedPayload(value: unknown): value is CachedFxPayload {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return isValidJpyToCnyRate(candidate['rate']) && typeof candidate['updatedAt'] === 'string';
}

function isValidLastSyncedDateRecord(value: unknown): value is LastSyncedDateRecord {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate['date'] === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(candidate['date']) &&
    isValidJpyToCnyRate(candidate['rate'])
  );
}

/**
 * 动态日元兑人民币汇率服务与日元官价每日自动刷新服务
 * - 多源容灾：主源（open.er-api.com）-> 备源（api.frankfurter.app）-> stale_cache -> 兜底固定汇率 0.048
 * - 区间熔断：强制校验 0.035 <= rate <= 0.065，超区间拒绝落库、告警并走降级兜底
 * - 双保险刷新：进程内每日北京时间 10:00 定时 + 启动/业务请求惰性补刷（带并发锁与分布式锁防重入）
 */
@Injectable()
export class FxService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FxService.name);
  private readonly nowFn: () => Date;
  private readonly disableAutoSchedule: boolean;

  private memoryCache: MemoryFxCache | null = null;
  private inflightLiveRequest: Promise<FxRateResult> | null = null;
  private inflightOfficialPriceRefresh: Promise<OfficialPriceRefreshResult> | null = null;
  private lastSyncedDate: string | null = null;
  private degradedCooldownUntilMs = 0;
  private dailyScheduleTimer: NodeJS.Timeout | null = null;
  private isDestroyed = false;

  constructor(
    private readonly configService: ConfigService,
    private readonly redisService: RedisService,
    @Optional() private readonly prisma?: PrismaService,
    @Optional()
    @Inject(FX_RUNTIME_OPTIONS)
    runtimeOptions?: FxRuntimeOptions,
  ) {
    this.nowFn = () => {
      if (!runtimeOptions?.now) {
        return new Date();
      }
      const value = runtimeOptions.now();
      return value instanceof Date ? value : new Date(value);
    };
    this.disableAutoSchedule = Boolean(runtimeOptions?.disableAutoSchedule);
  }

  onModuleInit(): void {
    if (this.disableAutoSchedule || !this.isDailySyncEnabled() || !this.prisma) {
      return;
    }
    this.scheduleNextDailyRefresh();
    this.triggerLazyDailyRefreshIfNeeded('startup');
  }

  onModuleDestroy(): void {
    this.isDestroyed = true;
    if (this.dailyScheduleTimer) {
      clearTimeout(this.dailyScheduleTimer);
      this.dailyScheduleTimer = null;
    }
  }

  getLastSyncedDate(): string | null {
    return this.lastSyncedDate;
  }

  async getJpyToCnyRate(options?: GetJpyToCnyRateOptions): Promise<FxRateResult> {
    const forceRefresh = Boolean(options?.forceRefresh);

    // 1. 环境变量显式覆盖
    const envRate = this.readEnvOverrideRate();
    if (envRate !== null) {
      return {
        base: 'JPY',
        quote: 'CNY',
        rate: envRate,
        source: 'env',
        updatedAt: this.nowFn().toISOString(),
      };
    }

    const nowMs = this.nowFn().getTime();

    if (!forceRefresh) {
      // 2. 进程内存缓存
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
          ...(this.memoryCache.provider ? { provider: this.memoryCache.provider } : {}),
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
          ...(cached.provider ? { provider: cached.provider } : {}),
          updatedAt: cached.updatedAt,
          expiresAtMs,
        };
        return {
          base: 'JPY',
          quote: 'CNY',
          rate: cached.rate,
          source: 'cache',
          ...(cached.provider ? { provider: cached.provider } : {}),
          updatedAt: cached.updatedAt,
        };
      }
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

  /**
   * 业务请求 / 启动时的惰性补刷入口（同步返回，绝不阻塞主请求）
   * 若检测到当日（Asia/Shanghai）尚未完成官方价刷新，则异步触发一次带并发锁保护的刷新
   */
  triggerLazyDailyRefreshIfNeeded(trigger = 'lazy_request'): boolean {
    if (this.isDestroyed || !this.isDailySyncEnabled() || !this.prisma) {
      return false;
    }

    const now = this.nowFn();
    const today = normalizeSnapshotDate(now).dateStr;
    if (this.lastSyncedDate === today) {
      return false;
    }
    if (this.inflightOfficialPriceRefresh) {
      return false;
    }
    if (this.degradedCooldownUntilMs > now.getTime()) {
      return false;
    }

    void this.ensureDailyOfficialPricesSynced({ trigger }).catch((error) => {
      const reason = sanitizeErrorSummary(error);
      this.logger.warn(`惰性日元官价汇率补刷异常 trigger=${trigger}: ${reason}`);
    });
    return true;
  }

  /**
   * 确保当日（Asia/Shanghai）日元官价已按最新汇率重算落库（带进程内 singleflight 防重入）
   */
  async ensureDailyOfficialPricesSynced(
    options?: RefreshOfficialPricesOptions,
  ): Promise<OfficialPriceRefreshResult> {
    if (this.inflightOfficialPriceRefresh) {
      return this.inflightOfficialPriceRefresh;
    }

    const pending = this.executeOfficialPriceRefresh(options ?? {}).finally(() => {
      if (this.inflightOfficialPriceRefresh === pending) {
        this.inflightOfficialPriceRefresh = null;
      }
    });
    this.inflightOfficialPriceRefresh = pending;
    return pending;
  }

  private scheduleNextDailyRefresh(): void {
    if (this.isDestroyed) return;
    if (this.dailyScheduleTimer) {
      clearTimeout(this.dailyScheduleTimer);
      this.dailyScheduleTimer = null;
    }

    const delayMs = computeDelayUntilNextBeijingTimeMs(
      this.nowFn(),
      DAILY_SYNC_BEIJING_HOUR,
      DAILY_SYNC_BEIJING_MINUTE,
    );
    this.logger.log(
      `已安排每日北京时间 10:00 日元官价汇率刷新，距下次触发约 ${Math.round(delayMs / 60_000)} 分钟`,
    );

    this.dailyScheduleTimer = setTimeout(() => {
      this.dailyScheduleTimer = null;
      if (this.isDestroyed) return;
      void this.ensureDailyOfficialPricesSynced({ trigger: 'daily_10am_timer' })
        .catch((error) => {
          const reason = sanitizeErrorSummary(error);
          this.logger.warn(`每日 10:00 日元官价定时刷新失败: ${reason}`);
        })
        .finally(() => {
          this.scheduleNextDailyRefresh();
        });
    }, delayMs);

    this.dailyScheduleTimer.unref?.();
  }

  private async executeOfficialPriceRefresh(
    options: RefreshOfficialPricesOptions,
  ): Promise<OfficialPriceRefreshResult> {
    const trigger = options.trigger ?? 'manual';
    const force = Boolean(options.force);
    const dryRun = Boolean(options.dryRun);
    const now = this.nowFn();
    const today = normalizeSnapshotDate(now).dateStr;

    if (!this.prisma) {
      const fx = await this.getJpyToCnyRate();
      return {
        trigger,
        date: today,
        dryRun,
        skipped: true,
        reason: 'prisma_unavailable',
        circuitBroken: false,
        rate: fx.rate,
        source: fx.source,
        ...(fx.provider ? { provider: fx.provider } : {}),
        totalJpyProducts: 0,
        changedCount: 0,
        updatedCount: 0,
        unchangedCount: 0,
      };
    }

    if (!force && !dryRun) {
      if (this.lastSyncedDate === today) {
        const fx = await this.getJpyToCnyRate();
        return {
          trigger,
          date: today,
          dryRun,
          skipped: true,
          reason: 'already_synced_today',
          circuitBroken: false,
          rate: fx.rate,
          source: fx.source,
          ...(fx.provider ? { provider: fx.provider } : {}),
          totalJpyProducts: 0,
          changedCount: 0,
          updatedCount: 0,
          unchangedCount: 0,
        };
      }

      const persistedRecord = await this.safeRedisGetJson(FX_OFFICIAL_PRICE_LAST_SYNCED_DATE_KEY);
      if (isValidLastSyncedDateRecord(persistedRecord) && persistedRecord.date === today) {
        this.lastSyncedDate = today;
        return {
          trigger,
          date: today,
          dryRun,
          skipped: true,
          reason: 'already_synced_today',
          circuitBroken: false,
          rate: persistedRecord.rate,
          source: persistedRecord.source,
          ...(persistedRecord.provider ? { provider: persistedRecord.provider } : {}),
          totalJpyProducts: 0,
          changedCount: 0,
          updatedCount: 0,
          unchangedCount: 0,
        };
      }
    }

    const lockToken = randomUUID();
    let lockAcquired = false;
    if (!dryRun && typeof this.redisService.acquireLock === 'function') {
      lockAcquired = await this.redisService.acquireLock(
        FX_OFFICIAL_PRICE_SYNC_LOCK_KEY,
        lockToken,
        FX_SYNC_LOCK_TTL_SECONDS,
      );
      if (!lockAcquired) {
        const fx = await this.getJpyToCnyRate();
        return {
          trigger,
          date: today,
          dryRun,
          skipped: true,
          reason: 'lock_busy',
          circuitBroken: false,
          rate: fx.rate,
          source: fx.source,
          ...(fx.provider ? { provider: fx.provider } : {}),
          totalJpyProducts: 0,
          changedCount: 0,
          updatedCount: 0,
          unchangedCount: 0,
        };
      }
    }

    try {
      // 拿到分布式锁后二次检查 Redis，避免多实例并发等待期间重复刷新
      if (!force && !dryRun) {
        const persistedRecord = await this.safeRedisGetJson(FX_OFFICIAL_PRICE_LAST_SYNCED_DATE_KEY);
        if (isValidLastSyncedDateRecord(persistedRecord) && persistedRecord.date === today) {
          this.lastSyncedDate = today;
          return {
            trigger,
            date: today,
            dryRun,
            skipped: true,
            reason: 'already_synced_today',
            circuitBroken: false,
            rate: persistedRecord.rate,
            source: persistedRecord.source,
            ...(persistedRecord.provider ? { provider: persistedRecord.provider } : {}),
            totalJpyProducts: 0,
            changedCount: 0,
            updatedCount: 0,
            unchangedCount: 0,
          };
        }
      }

      // 写库前强校验外部传入汇率（若非法，拒绝落库并走降级兜底）
      if (options.rateOverride !== undefined) {
        if (!isValidJpyToCnyRate(options.rateOverride)) {
          this.logger.warn(
            `[FX熔断] 拒绝落库：外部指定汇率 ${String(options.rateOverride)} 超出安全区间 [${FX_MIN_SAFE_JPY_TO_CNY_RATE}, ${FX_MAX_SAFE_JPY_TO_CNY_RATE}]，走降级兜底`,
          );
          const degraded = await this.resolveDegradedFallbackRate();
          this.degradedCooldownUntilMs = this.nowFn().getTime() + DEGRADED_DAILY_SYNC_COOLDOWN_MS;
          return {
            trigger,
            date: today,
            dryRun,
            skipped: true,
            reason: 'rate_out_of_range',
            circuitBroken: true,
            rate: degraded.rate,
            source: degraded.source,
            ...(degraded.provider ? { provider: degraded.provider } : {}),
            totalJpyProducts: 0,
            changedCount: 0,
            updatedCount: 0,
            unchangedCount: 0,
          };
        }
      }

      const fx: FxRateResult =
        options.rateOverride !== undefined
          ? {
              base: 'JPY',
              quote: 'CNY',
              rate: options.rateOverride,
              source: 'env',
              updatedAt: this.nowFn().toISOString(),
            }
          : await this.getJpyToCnyRate({ forceRefresh: true });

      // 写库前再次强制执行区间熔断护栏
      if (!isValidJpyToCnyRate(fx.rate)) {
        this.logger.warn(
          `[FX熔断] 拒绝落库：汇率 ${String(fx.rate)} 超出安全区间 [${FX_MIN_SAFE_JPY_TO_CNY_RATE}, ${FX_MAX_SAFE_JPY_TO_CNY_RATE}]，走降级兜底`,
        );
        const degraded = await this.resolveDegradedFallbackRate();
        this.degradedCooldownUntilMs = this.nowFn().getTime() + DEGRADED_DAILY_SYNC_COOLDOWN_MS;
        return {
          trigger,
          date: today,
          dryRun,
          skipped: true,
          reason: 'rate_out_of_range',
          circuitBroken: true,
          rate: degraded.rate,
          source: degraded.source,
          ...(degraded.provider ? { provider: degraded.provider } : {}),
          totalJpyProducts: 0,
          changedCount: 0,
          updatedCount: 0,
          unchangedCount: 0,
        };
      }

      // 若全部实时上游均失败或熔断降级（stale_cache / fallback），拒绝覆盖全库已有官价并设置短冷却等待恢复
      if (fx.source === 'stale_cache' || fx.source === 'fallback') {
        this.logger.warn(
          `[FX降级] 实时汇率源全部不可用，已降级为 ${fx.source}(rate=${fx.rate})；跳过全库覆盖写库，将在冷却后重试`,
        );
        this.degradedCooldownUntilMs = this.nowFn().getTime() + DEGRADED_DAILY_SYNC_COOLDOWN_MS;
        return {
          trigger,
          date: today,
          dryRun,
          skipped: true,
          reason: `degraded_${fx.source}`,
          circuitBroken: true,
          rate: fx.rate,
          source: fx.source,
          ...(fx.provider ? { provider: fx.provider } : {}),
          totalJpyProducts: 0,
          changedCount: 0,
          updatedCount: 0,
          unchangedCount: 0,
        };
      }

      const jpyProducts = await this.prisma.toyProduct.findMany({
        where: {
          officialCurrency: CurrencyCode.JPY,
          officialOriginalAmount: { not: null, gt: 0 },
        },
        select: {
          id: true,
          officialOriginalAmount: true,
          officialPriceCents: true,
        },
      });

      const updates: Array<{ id: string; nextOfficialPriceCents: number }> = [];
      for (const product of jpyProducts) {
        if (
          typeof product.officialOriginalAmount !== 'number' ||
          !Number.isInteger(product.officialOriginalAmount) ||
          product.officialOriginalAmount <= 0
        ) {
          continue;
        }
        const nextOfficialPriceCents = convertToCnyCents(
          product.officialOriginalAmount,
          CurrencyCode.JPY,
          fx.rate,
        );
        if (nextOfficialPriceCents !== product.officialPriceCents) {
          updates.push({ id: product.id, nextOfficialPriceCents });
        }
      }

      let updatedCount = 0;
      if (!dryRun && updates.length > 0) {
        for (let i = 0; i < updates.length; i += DB_UPDATE_BATCH_SIZE) {
          const batch = updates.slice(i, i + DB_UPDATE_BATCH_SIZE);
          await Promise.all(
            batch.map((item) =>
              this.prisma!.toyProduct.update({
                where: { id: item.id },
                data: { officialPriceCents: item.nextOfficialPriceCents },
              }),
            ),
          );
          updatedCount += batch.length;
        }
      }

      if (!dryRun) {
        this.lastSyncedDate = today;
        this.degradedCooldownUntilMs = 0;
        const record: LastSyncedDateRecord = {
          date: today,
          rate: fx.rate,
          source: fx.source,
          ...(fx.provider ? { provider: fx.provider } : {}),
          updatedCount,
          updatedAt: this.nowFn().toISOString(),
        };
        await this.safeRedisSetJson(
          FX_OFFICIAL_PRICE_LAST_SYNCED_DATE_KEY,
          record,
          FX_LAST_SYNCED_DATE_TTL_SECONDS,
        );

        if (updatedCount > 0 && typeof this.redisService.delByPrefix === 'function') {
          try {
            await this.redisService.delByPrefix(SEARCH_CACHE_PREFIX);
          } catch (error) {
            const reason = sanitizeErrorSummary(error);
            this.logger.warn(`刷新日元官价后清理搜索缓存失败: ${reason}`);
          }
        }
      }

      const unchangedCount = jpyProducts.length - updates.length;
      this.logger.log(
        `日元官价每日汇率刷新完成 trigger=${trigger} date=${today} dryRun=${dryRun} rate=${fx.rate} source=${fx.source}${fx.provider ? ` provider=${fx.provider}` : ''} total=${jpyProducts.length} changed=${updates.length} updated=${updatedCount}`,
      );

      return {
        trigger,
        date: today,
        dryRun,
        skipped: false,
        circuitBroken: false,
        rate: fx.rate,
        source: fx.source,
        ...(fx.provider ? { provider: fx.provider } : {}),
        totalJpyProducts: jpyProducts.length,
        changedCount: updates.length,
        updatedCount,
        unchangedCount,
      };
    } finally {
      if (lockAcquired && typeof this.redisService.releaseLock === 'function') {
        await this.redisService.releaseLock(FX_OFFICIAL_PRICE_SYNC_LOCK_KEY, lockToken);
      }
    }
  }

  private isDailySyncEnabled(): boolean {
    return parseBooleanEnv(this.configService.get<string>('FX_DAILY_SYNC_ENABLED'), true);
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
      `忽略非法 FX_JPY_TO_CNY_RATE 配置: "${trimmed}"（要求位于 [${FX_MIN_SAFE_JPY_TO_CNY_RATE}, ${FX_MAX_SAFE_JPY_TO_CNY_RATE}] 区间内）`,
    );
    return null;
  }

  private getApiUrls(): string[] {
    const primary =
      this.configService.get<string>('FX_API_URL')?.trim() || DEFAULT_FX_PRIMARY_API_URL;
    const rawFallback = this.configService.get<string>('FX_FALLBACK_API_URL');
    let fallback: string | null;
    if (rawFallback === undefined) {
      fallback = DEFAULT_FX_FALLBACK_API_URL;
    } else {
      const trimmed = rawFallback.trim();
      fallback =
        !trimmed || trimmed.toUpperCase() === 'NONE' || trimmed.toLowerCase() === 'false'
          ? null
          : trimmed;
    }

    const urls = [primary];
    if (fallback && fallback !== primary) {
      urls.push(fallback);
    }
    return urls;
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
    const apiUrls = this.getApiUrls();
    const timeoutMs = this.getTimeoutMs();

    for (const apiUrl of apiUrls) {
      const provider = extractProviderLabel(apiUrl);
      try {
        const response = await fetch(apiUrl, {
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }

        const payload: unknown = await response.json();
        const rate = extractCnyRateFromPayload(payload);
        if (!isValidJpyToCnyRate(rate)) {
          this.logger.warn(
            `[FX熔断] 汇率源 ${provider} 返回异常 CNY 汇率=${String(rate)}，超出安全区间 [${FX_MIN_SAFE_JPY_TO_CNY_RATE}, ${FX_MAX_SAFE_JPY_TO_CNY_RATE}]，拒绝采用并尝试下一个源`,
          );
          continue;
        }

        const now = this.nowFn();
        const updatedAt = now.toISOString();
        const expiresAtMs = now.getTime() + FX_CACHE_TTL_SECONDS * 1000;
        const cachePayload: CachedFxPayload = {
          rate,
          updatedAt,
          provider,
          expiresAtMs,
        };

        this.memoryCache = { rate, source: 'cache', provider, updatedAt, expiresAtMs };

        await Promise.all([
          this.safeRedisSetJson(FX_JPY_CNY_CACHE_KEY, cachePayload, FX_CACHE_TTL_SECONDS),
          this.safeRedisSetJson(
            FX_JPY_CNY_LAST_KNOWN_KEY,
            { rate, updatedAt, provider },
            FX_LAST_KNOWN_TTL_SECONDS,
          ),
        ]);

        return {
          base: 'JPY',
          quote: 'CNY',
          rate,
          source: 'live',
          provider,
          updatedAt,
        };
      } catch (error) {
        const reason = sanitizeErrorSummary(error);
        this.logger.warn(`实时日元汇率拉取失败 provider=${provider}，尝试回退: ${reason}`);
      }
    }

    return this.resolveDegradedFallbackRate();
  }

  private async resolveDegradedFallbackRate(): Promise<FxRateResult> {
    const now = this.nowFn();

    // 5. 降级读取上次真实汇率备份（短时写入进程缓存，防止外部接口故障期间反复穿透）
    const lastKnown = await this.safeRedisGetJson(FX_JPY_CNY_LAST_KNOWN_KEY);
    if (isValidCachedPayload(lastKnown)) {
      this.memoryCache = {
        rate: lastKnown.rate,
        source: 'stale_cache',
        ...(lastKnown.provider ? { provider: lastKnown.provider } : {}),
        updatedAt: lastKnown.updatedAt,
        expiresAtMs: now.getTime() + DEGRADED_MEMORY_CACHE_TTL_MS,
      };
      return {
        base: 'JPY',
        quote: 'CNY',
        rate: lastKnown.rate,
        source: 'stale_cache',
        ...(lastKnown.provider ? { provider: lastKnown.provider } : {}),
        updatedAt: lastKnown.updatedAt,
      };
    }

    // 6. 最终回退默认汇率 0.048（短时写入进程缓存，避免持续超时堆积）
    const fallbackUpdatedAt = now.toISOString();
    this.memoryCache = {
      rate: DEFAULT_JPY_TO_CNY_RATE,
      source: 'fallback',
      updatedAt: fallbackUpdatedAt,
      expiresAtMs: now.getTime() + DEGRADED_MEMORY_CACHE_TTL_MS,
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

  private async safeRedisSetJson(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    try {
      await this.redisService.setJson(key, value, ttlSeconds);
    } catch (error) {
      const reason = sanitizeErrorSummary(error);
      this.logger.warn(`写入 Redis 汇率缓存失败 key=${key}: ${reason}`);
    }
  }
}
