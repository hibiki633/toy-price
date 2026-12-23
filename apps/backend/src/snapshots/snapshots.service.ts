import { randomUUID } from 'node:crypto';
import {
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JumpType, PlatformCode, type CurrencyCode } from '@toy-price/api-types';
import { convertToCnyCents } from '@toy-price/shared';
import { AdaptersService } from '../adapters/adapters.service';
import { PriceAlertsService, type AlertEvaluationSummary } from '../alerts/price-alerts.service';
import { normalizeSnapshotDate } from '../common/snapshot-date.util';
import { OfferClassifyService } from '../matching/offer-classify.service';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';

export { normalizeSnapshotDate };

const DEFAULT_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000;
const DEFAULT_DISCOVER_LIMIT_PER_PLATFORM = 5;
const MAX_DISCOVER_LIMIT_PER_PLATFORM = 50;
const MAX_DISCOVER_KEYWORD_LENGTH = 100;
const DEFAULT_PLATFORM_FAILURE_ALERT_THRESHOLD = 3;
const DEFAULT_RUN_FAILURE_RATE_ALERT_THRESHOLD = 0.5;
const DEFAULT_ERROR_SUMMARY_MAX_LENGTH = 200;
const SNAPSHOT_LOCK_KEY = 'snapshots:sync:lock';
const SNAPSHOT_LOCK_TTL_SECONDS = 300;
const SEARCH_CACHE_PREFIX = 'products:search:';
const DISCOVER_SCALE_TOKEN_REGEX = /(?<!\d)1\s*[/／]\s*(?:144|100|60|72|48|12)(?!\d)/g;
const BOX_SET_KEYWORD_REGEX = /(?:端盒|整盒|整端)/;
const URL_CREDENTIALS_REGEX = /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/\s@]+)@/g;
const AUTH_SCHEME_TOKEN_REGEX = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
const SECRET_PREFIX_TOKEN_REGEX = /\b(?:sk|pk|ghp|gho|xoxb|xoxp)-[A-Za-z0-9_-]{8,}\b/g;
const SENSITIVE_KEY_VALUE_REGEX =
  /((?:[A-Za-z0-9_-]*(?:secret|token|password|passwd|pwd|api[_-]?key|private[_-]?key|access[_-]?key|app[_-]?key))|(?:(?<![A-Za-z0-9_-])(?:authorization|cookie|set-cookie|sign|signature)))(["']?\s*[:=]\s*)(?:"([^"]*)"|'([^']*)'|(?:(?:Bearer|Basic)\s+)?([^\s,&;)}\]"']+))/gi;
const ALL_SYNC_STAGES: readonly SnapshotSyncStage[] = [
  'discover',
  'sync_listings',
  'capture_snapshots',
  'cache_invalidation',
  'price_alerts',
  'scheduled_sync',
];
const TAOBAO_GENERIC_DETAIL_HOSTS = new Set([
  'item.taobao.com',
  'detail.tmall.com',
  'detail.tmall.hk',
  'detail.m.tmall.com',
  'chaoshi.detail.tmall.com',
  'h5.m.taobao.com',
  'a.m.taobao.com',
]);
const TAOBAO_PROMO_QUERY_KEYS = ['union_lens', 'ali_refid', 'ali_trackid', 'tk_cps_ut', 'cps'];

function isValidHttpUrl(raw?: string | null): boolean {
  if (typeof raw !== 'string') {
    return false;
  }
  const trimmed = raw.trim();
  if (!trimmed || !/^https?:\/\/\S+$/i.test(trimmed)) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname)
    );
  } catch {
    return false;
  }
}

function isTaobaoGenericDetailUrl(raw?: string | null): boolean {
  if (!isValidHttpUrl(raw)) {
    return false;
  }
  const parsed = new URL(raw!.trim());
  if (!TAOBAO_GENERIC_DETAIL_HOSTS.has(parsed.hostname.toLowerCase())) {
    return false;
  }
  // 详情页 URL 若携带明确联盟推广追踪参数，不视为普通详情页
  for (const key of TAOBAO_PROMO_QUERY_KEYS) {
    if (parsed.searchParams.get(key)?.trim()) {
      return false;
    }
  }
  return true;
}

function hasValidTaobaoJumpInfo(jumpType?: string | null, jumpPayload?: string | null): boolean {
  if (typeof jumpPayload !== 'string') {
    return false;
  }
  const trimmed = jumpPayload.trim();
  if (!trimmed) {
    return false;
  }
  if (jumpType === JumpType.H5_LINK) {
    return isValidHttpUrl(trimmed);
  }
  if (jumpType === JumpType.COPY_CODE) {
    // 历史遗留裸数字 ID 不应视为有效淘口令，允许刷新升级为合法链接
    return !/^\d+$/.test(trimmed);
  }
  return jumpType === JumpType.MINI_PROGRAM;
}

/**
 * 判断定时刷新淘宝报价时是否应保留库内既有跳转信息，避免推广链被普通详情页或无效跳转覆盖降级
 */
export function shouldPreserveExistingTaobaoJump(
  existing: { jumpType?: string | null; jumpPayload?: string | null },
  incoming: { jumpType?: string | null; jumpPayload?: string | null },
): boolean {
  if (!hasValidTaobaoJumpInfo(existing.jumpType, existing.jumpPayload)) {
    return false;
  }
  if (!hasValidTaobaoJumpInfo(incoming.jumpType, incoming.jumpPayload)) {
    return true;
  }
  if (incoming.jumpType === JumpType.H5_LINK && isTaobaoGenericDetailUrl(incoming.jumpPayload)) {
    return true;
  }
  return false;
}

function stripPairedParentheses(text: string): string {
  let result = text;
  let prev: string;
  do {
    prev = result;
    result = result.replace(/（[^（）]*）/g, ' ').replace(/\([^()]*\)/g, ' ');
  } while (result !== prev);
  return result;
}

/**
 * 构造自动发现阶段使用的电商检索词（与 scripts/discover-catalog.mjs 的 buildSearchKeyword 保持一致）
 * - 优先使用清洗后的中文商品名：去除中/英文括号及说明、去除比例词、压缩空白
 * - 若原始名称含端盒/整盒/整端语义且清洗后丢失，则末尾追加「端盒」
 * - 仅当清洗后为空时回退 modelCode
 */
export function buildDiscoverKeyword(name?: string | null, modelCode?: string | null): string {
  const rawName = typeof name === 'string' ? name.trim() : '';
  const isBoxSet = BOX_SET_KEYWORD_REGEX.test(rawName);
  const cleanedName = rawName
    ? stripPairedParentheses(rawName)
        .replace(DISCOVER_SCALE_TOKEN_REGEX, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    : '';
  const keywordFromName =
    cleanedName && isBoxSet && !BOX_SET_KEYWORD_REGEX.test(cleanedName)
      ? `${cleanedName} 端盒`
      : cleanedName;
  const fallbackModelCode = typeof modelCode === 'string' ? modelCode.trim() : '';
  const chosen = keywordFromName || fallbackModelCode;
  return chosen.slice(0, MAX_DISCOVER_KEYWORD_LENGTH).trim();
}

/**
 * 将异常对象归一化为单行、脱敏、截断后的错误摘要，防止日志或状态接口泄漏凭据、密钥或 .env 值
 */
export function sanitizeErrorSummary(
  error: unknown,
  maxLength = DEFAULT_ERROR_SUMMARY_MAX_LENGTH,
): string {
  const raw =
    error instanceof Error
      ? error.message || error.name
      : typeof error === 'string'
        ? error
        : String(error ?? '');
  const singleLine = raw.replace(/\s+/g, ' ').trim();
  if (!singleLine) {
    return 'unknown error';
  }

  const redacted = singleLine
    .replace(URL_CREDENTIALS_REGEX, '$1[REDACTED]@')
    .replace(AUTH_SCHEME_TOKEN_REGEX, '$1 [REDACTED]')
    .replace(
      SENSITIVE_KEY_VALUE_REGEX,
      (_match, key: string, sep: string, dq?: string, sq?: string) => {
        if (dq !== undefined) {
          return `${key}${sep}"[REDACTED]"`;
        }
        if (sq !== undefined) {
          return `${key}${sep}'[REDACTED]'`;
        }
        return `${key}${sep}[REDACTED]`;
      },
    )
    .replace(SECRET_PREFIX_TOKEN_REGEX, '[REDACTED]');

  const safeMax = Number.isFinite(maxLength) && maxLength >= 16 ? Math.trunc(maxLength) : 200;
  if (redacted.length <= safeMax) {
    return redacted;
  }
  return `${redacted.slice(0, safeMax - 3)}...`;
}

export type SnapshotSyncStage =
  | 'discover'
  | 'sync_listings'
  | 'capture_snapshots'
  | 'cache_invalidation'
  | 'price_alerts'
  | 'scheduled_sync';

export type SnapshotHealthStatus = 'idle' | 'healthy' | 'degraded' | 'unhealthy';

export interface PlatformFailureStats {
  platform: PlatformCode;
  totalChecks: number;
  totalFailures: number;
  consecutiveFailures: number;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastError: string | null;
}

export interface StageFailureStats {
  stage: SnapshotSyncStage;
  totalFailures: number;
  consecutiveFailures: number;
  lastFailureAt: string | null;
  lastError: string | null;
}

export interface SnapshotRunFailureBreakdown {
  byPlatform: Partial<Record<PlatformCode, number>>;
  byStage: Partial<Record<SnapshotSyncStage, number>>;
}

export interface SnapshotRunSummary {
  startedAt: string;
  finishedAt: string;
  durationMs?: number;
  snapshotDate: string;
  listingsChecked: number;
  listingsUpdated: number;
  snapshotsUpserted: number;
  discoveredMatched?: number;
  discoveredPersisted?: number;
  errors: number;
  failureRate?: number;
  failureBreakdown?: SnapshotRunFailureBreakdown;
  skipped: boolean;
  reason?: string;
  alerts?: AlertEvaluationSummary;
}

export interface SnapshotsLastRunStats {
  snapshotDate: string;
  durationMs: number;
  listingsChecked: number;
  listingsUpdated: number;
  snapshotsUpserted: number;
  errors: number;
  failureRate: number;
  skipped: boolean;
}

export interface SnapshotsHealthSummary {
  status: SnapshotHealthStatus;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  consecutiveFailures: number;
  totalRuns: number;
  totalFailedRuns: number;
  lastError: string | null;
  lastRunStats: SnapshotsLastRunStats | null;
}

export interface SnapshotsFailureMetrics {
  byPlatform: Record<string, PlatformFailureStats>;
  byStage: Record<string, StageFailureStats>;
}

export interface SnapshotsStatusDto {
  enabled: boolean;
  discoverEnabled: boolean;
  intervalMs: number;
  isRunning: boolean;
  adapters: Array<{ platform: PlatformCode; configured: boolean }>;
  lastRun: SnapshotRunSummary | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  consecutiveFailures: number;
  health: SnapshotsHealthSummary;
  failures: SnapshotsFailureMetrics;
}

interface SyncRunFailureContext {
  byPlatform: Partial<Record<PlatformCode, number>>;
  byStage: Partial<Record<SnapshotSyncStage, number>>;
  lastError: string | null;
}

/**
 * 价格同步与每日价格快照服务
 * - 刷新已配置平台（淘宝 / 拼多多）的现有 PlatformListing 报价
 * - 汇总每个商品各平台当前有货最低价，幂等写入 PriceSnapshot
 * - 通过 SNAPSHOT_SYNC_ENABLED 与 SNAPSHOT_SYNC_INTERVAL_MS 控制定时调度
 */
@Injectable()
export class SnapshotsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SnapshotsService.name);
  private timer: NodeJS.Timeout | null = null;
  private isRunning = false;
  private lastRun: SnapshotRunSummary | null = null;
  private lastSuccessAt: string | null = null;
  private lastFailureAt: string | null = null;
  private lastError: string | null = null;
  private consecutiveFailures = 0;
  private totalRuns = 0;
  private totalFailedRuns = 0;
  private readonly platformStats = new Map<PlatformCode, PlatformFailureStats>();
  private readonly stageStats = new Map<SnapshotSyncStage, StageFailureStats>(
    ALL_SYNC_STAGES.map((stage) => [
      stage,
      {
        stage,
        totalFailures: 0,
        consecutiveFailures: 0,
        lastFailureAt: null,
        lastError: null,
      },
    ]),
  );

  constructor(
    private readonly configService: ConfigService,
    private readonly prisma: PrismaService,
    private readonly redisService: RedisService,
    private readonly adaptersService: AdaptersService,
    @Optional() private readonly priceAlertsService?: PriceAlertsService,
    @Optional() private readonly offerClassifyService?: OfferClassifyService,
  ) {}

  get isEnabled(): boolean {
    const raw = this.configService.get<string>('SNAPSHOT_SYNC_ENABLED', 'false');
    return String(raw).toLowerCase() === 'true';
  }

  get isDiscoverEnabled(): boolean {
    const raw = this.configService.get<string>('SNAPSHOT_DISCOVER_ENABLED', 'false');
    return String(raw).toLowerCase() === 'true';
  }

  get discoverLimitPerPlatform(): number {
    const rawValue = this.configService.get<string | number>(
      'SNAPSHOT_DISCOVER_LIMIT_PER_PLATFORM',
      DEFAULT_DISCOVER_LIMIT_PER_PLATFORM,
    );
    if (
      rawValue === undefined ||
      rawValue === null ||
      (typeof rawValue === 'string' && rawValue.trim() === '')
    ) {
      return DEFAULT_DISCOVER_LIMIT_PER_PLATFORM;
    }
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed)) {
      return DEFAULT_DISCOVER_LIMIT_PER_PLATFORM;
    }
    return Math.min(MAX_DISCOVER_LIMIT_PER_PLATFORM, Math.max(1, Math.trunc(parsed)));
  }

  get intervalMs(): number {
    const raw = Number(
      this.configService.get<string | number>(
        'SNAPSHOT_SYNC_INTERVAL_MS',
        DEFAULT_SYNC_INTERVAL_MS,
      ),
    );
    return Number.isFinite(raw) && raw >= 60_000 ? raw : DEFAULT_SYNC_INTERVAL_MS;
  }

  get platformFailureAlertThreshold(): number {
    const raw = Number(
      this.configService.get<string | number>(
        'SNAPSHOT_PLATFORM_FAILURE_ALERT_THRESHOLD',
        DEFAULT_PLATFORM_FAILURE_ALERT_THRESHOLD,
      ),
    );
    return Number.isFinite(raw) && raw >= 1
      ? Math.trunc(raw)
      : DEFAULT_PLATFORM_FAILURE_ALERT_THRESHOLD;
  }

  get runFailureRateAlertThreshold(): number {
    const raw = Number(
      this.configService.get<string | number>(
        'SNAPSHOT_RUN_FAILURE_RATE_ALERT_THRESHOLD',
        DEFAULT_RUN_FAILURE_RATE_ALERT_THRESHOLD,
      ),
    );
    return Number.isFinite(raw) && raw > 0 && raw <= 1
      ? raw
      : DEFAULT_RUN_FAILURE_RATE_ALERT_THRESHOLD;
  }

  onModuleInit(): void {
    if (!this.isEnabled) {
      this.logger.log('定时价格快照任务未启用（SNAPSHOT_SYNC_ENABLED != true）');
      return;
    }

    this.logger.log(`定时价格快照任务已启动，间隔 ${this.intervalMs}ms`);
    this.timer = setInterval(() => {
      void this.runScheduledSync().catch((error: unknown) => {
        const message = sanitizeErrorSummary(error);
        this.logger.error(`定时价格快照任务异常 stage=scheduled_sync error="${message}"`);
      });
    }, this.intervalMs);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private getOrCreatePlatformStats(platform: PlatformCode): PlatformFailureStats {
    let entry = this.platformStats.get(platform);
    if (!entry) {
      entry = {
        platform,
        totalChecks: 0,
        totalFailures: 0,
        consecutiveFailures: 0,
        lastSuccessAt: null,
        lastFailureAt: null,
        lastError: null,
      };
      this.platformStats.set(platform, entry);
    }
    return entry;
  }

  private getOrCreateStageStats(stage: SnapshotSyncStage): StageFailureStats {
    let entry = this.stageStats.get(stage);
    if (!entry) {
      entry = {
        stage,
        totalFailures: 0,
        consecutiveFailures: 0,
        lastFailureAt: null,
        lastError: null,
      };
      this.stageStats.set(stage, entry);
    }
    return entry;
  }

  private recordStageSuccess(stage: SnapshotSyncStage): void {
    const stats = this.getOrCreateStageStats(stage);
    stats.consecutiveFailures = 0;
  }

  private recordStageFailure(
    stage: SnapshotSyncStage,
    sanitizedError: string,
    occurredAt: string,
    runContext?: SyncRunFailureContext,
  ): StageFailureStats {
    const stats = this.getOrCreateStageStats(stage);
    stats.totalFailures += 1;
    stats.consecutiveFailures += 1;
    stats.lastFailureAt = occurredAt;
    stats.lastError = sanitizedError;
    if (runContext) {
      runContext.byStage[stage] = (runContext.byStage[stage] ?? 0) + 1;
      runContext.lastError = sanitizedError;
    }
    return stats;
  }

  private computeHealthStatus(): SnapshotHealthStatus {
    const hasPlatformConsecutiveBreach = Array.from(this.platformStats.values()).some(
      (item) => item.consecutiveFailures >= this.platformFailureAlertThreshold,
    );
    const hasPlatformActiveFailure = Array.from(this.platformStats.values()).some(
      (item) => item.consecutiveFailures > 0,
    );
    const hasStageActiveFailure = Array.from(this.stageStats.values()).some(
      (item) => item.consecutiveFailures > 0,
    );

    if (
      this.totalRuns === 0 &&
      this.lastFailureAt === null &&
      !hasPlatformActiveFailure &&
      !hasStageActiveFailure
    ) {
      return 'idle';
    }

    const lastRunHighFailureRate =
      this.lastRun !== null &&
      !this.lastRun.skipped &&
      this.lastRun.errors > 0 &&
      (this.lastRun.failureRate ?? 0) >= this.runFailureRateAlertThreshold;

    if (
      this.consecutiveFailures >= this.platformFailureAlertThreshold ||
      hasPlatformConsecutiveBreach ||
      lastRunHighFailureRate
    ) {
      return 'unhealthy';
    }

    if (this.consecutiveFailures > 0 || hasPlatformActiveFailure || hasStageActiveFailure) {
      return 'degraded';
    }

    return 'healthy';
  }

  getStatus(): SnapshotsStatusDto {
    const adapters = this.adaptersService.getStatus();
    const byPlatform: Record<string, PlatformFailureStats> = {};
    for (const adapter of adapters) {
      const existing = this.platformStats.get(adapter.platform);
      byPlatform[adapter.platform] = existing
        ? { ...existing }
        : {
            platform: adapter.platform,
            totalChecks: 0,
            totalFailures: 0,
            consecutiveFailures: 0,
            lastSuccessAt: null,
            lastFailureAt: null,
            lastError: null,
          };
    }
    for (const [platform, stats] of this.platformStats.entries()) {
      byPlatform[platform] = { ...stats };
    }

    const byStage: Record<string, StageFailureStats> = {};
    for (const [stage, stats] of this.stageStats.entries()) {
      byStage[stage] = { ...stats };
    }

    const lastRunCopy: SnapshotRunSummary | null = this.lastRun
      ? {
          ...this.lastRun,
          ...(this.lastRun.failureBreakdown
            ? {
                failureBreakdown: {
                  byPlatform: { ...this.lastRun.failureBreakdown.byPlatform },
                  byStage: { ...this.lastRun.failureBreakdown.byStage },
                },
              }
            : {}),
          ...(this.lastRun.alerts ? { alerts: { ...this.lastRun.alerts } } : {}),
        }
      : null;

    const lastRunStats: SnapshotsLastRunStats | null = this.lastRun
      ? {
          snapshotDate: this.lastRun.snapshotDate,
          durationMs: this.lastRun.durationMs ?? 0,
          listingsChecked: this.lastRun.listingsChecked,
          listingsUpdated: this.lastRun.listingsUpdated,
          snapshotsUpserted: this.lastRun.snapshotsUpserted,
          errors: this.lastRun.errors,
          failureRate: this.lastRun.failureRate ?? 0,
          skipped: this.lastRun.skipped,
        }
      : null;

    return {
      enabled: this.isEnabled,
      discoverEnabled: this.isDiscoverEnabled,
      intervalMs: this.intervalMs,
      isRunning: this.isRunning,
      adapters,
      lastRun: lastRunCopy,
      lastSuccessAt: this.lastSuccessAt,
      lastFailureAt: this.lastFailureAt,
      consecutiveFailures: this.consecutiveFailures,
      health: {
        status: this.computeHealthStatus(),
        lastSuccessAt: this.lastSuccessAt,
        lastFailureAt: this.lastFailureAt,
        consecutiveFailures: this.consecutiveFailures,
        totalRuns: this.totalRuns,
        totalFailedRuns: this.totalFailedRuns,
        lastError: this.lastError,
        lastRunStats,
      },
      failures: {
        byPlatform,
        byStage,
      },
    };
  }

  /**
   * 同步单个商品下已配置平台的最新报价
   */
  async syncProductListings(productId: string): Promise<{
    checked: number;
    updated: number;
    errors: number;
  }> {
    return this.syncProductListingsInternal(productId);
  }

  private async syncProductListingsInternal(
    productId: string,
    runContext?: SyncRunFailureContext,
  ): Promise<{
    checked: number;
    updated: number;
    errors: number;
  }> {
    const listings = await this.prisma.platformListing.findMany({
      where: { productId },
    });

    let checked = 0;
    let updated = 0;
    let errors = 0;
    const alertThreshold = this.platformFailureAlertThreshold;

    for (const listing of listings) {
      const platform = listing.platform as PlatformCode;
      const adapter = this.adaptersService.getAdapter(platform);
      if (!adapter || !adapter.isConfigured) {
        continue;
      }

      checked += 1;
      const platformStats = this.getOrCreatePlatformStats(platform);
      platformStats.totalChecks += 1;
      const itemStartedAtMs = Date.now();

      try {
        const offer = await this.adaptersService.fetchByExternalId(
          platform,
          listing.externalItemId,
        );
        if (!offer) {
          continue;
        }

        const cnyPriceCents = convertToCnyCents(
          offer.originalPriceAmount,
          offer.currency as CurrencyCode,
        );

        const preserveJump =
          platform === PlatformCode.TAOBAO &&
          shouldPreserveExistingTaobaoJump(
            { jumpType: listing.jumpType, jumpPayload: listing.jumpPayload },
            { jumpType: offer.jumpType, jumpPayload: offer.jumpPayload },
          );

        await this.prisma.platformListing.update({
          where: { id: listing.id },
          data: {
            title: offer.title,
            ...(offer.shopName ? { shopName: offer.shopName } : {}),
            currency: offer.currency,
            originalPriceAmount: offer.originalPriceAmount,
            cnyPriceCents,
            inStock: offer.inStock,
            ...(!preserveJump
              ? {
                  jumpType: offer.jumpType,
                  jumpPayload: offer.jumpPayload,
                }
              : {}),
            lastSyncedAt: new Date(),
          },
        });
        updated += 1;
        platformStats.consecutiveFailures = 0;
        platformStats.lastSuccessAt = new Date().toISOString();
        this.recordStageSuccess('sync_listings');
      } catch (error) {
        errors += 1;
        const durationMs = Date.now() - itemStartedAtMs;
        const failedAt = new Date().toISOString();
        const sanitizedError = sanitizeErrorSummary(error);

        platformStats.totalFailures += 1;
        platformStats.consecutiveFailures += 1;
        platformStats.lastFailureAt = failedAt;
        platformStats.lastError = sanitizedError;
        this.recordStageFailure('sync_listings', sanitizedError, failedAt, runContext);
        if (runContext) {
          runContext.byPlatform[platform] = (runContext.byPlatform[platform] ?? 0) + 1;
        } else {
          this.lastFailureAt = failedAt;
          this.lastError = sanitizedError;
        }

        this.logger.warn(
          `刷新报价失败 stage=sync_listings platform=${platform} productId=${productId} externalItemId=${listing.externalItemId} durationMs=${durationMs} consecutiveFailures=${platformStats.consecutiveFailures} error="${sanitizedError}"`,
        );

        if (platformStats.consecutiveFailures >= alertThreshold) {
          this.logger.error(
            `[SNAPSHOT_ALERT] type=platform_consecutive_failures stage=sync_listings platform=${platform} productId=${productId} externalItemId=${listing.externalItemId} consecutiveFailures=${platformStats.consecutiveFailures} threshold=${alertThreshold} durationMs=${durationMs} error="${sanitizedError}"`,
          );
        }
      }
    }

    return { checked, updated, errors };
  }

  /**
   * 汇总所有商品各平台当前有货最低价，幂等写入当日 PriceSnapshot
   */
  async captureDailySnapshots(date: Date = new Date()): Promise<number> {
    const { dateObj } = normalizeSnapshotDate(date);
    const listings = await this.prisma.platformListing.findMany({
      where: { inStock: true },
      select: {
        productId: true,
        platform: true,
        cnyPriceCents: true,
      },
    });

    const lowestMap = new Map<
      string,
      { productId: string; platform: PlatformCode; cnyPriceCents: number }
    >();

    for (const listing of listings) {
      const key = `${listing.productId}::${listing.platform}`;
      const existing = lowestMap.get(key);
      if (!existing || listing.cnyPriceCents < existing.cnyPriceCents) {
        lowestMap.set(key, {
          productId: listing.productId,
          platform: listing.platform as PlatformCode,
          cnyPriceCents: listing.cnyPriceCents,
        });
      }
    }

    let upserted = 0;
    for (const entry of lowestMap.values()) {
      const existingSnap = await this.prisma.priceSnapshot.findUnique({
        where: {
          productId_platform_snapshotDate: {
            productId: entry.productId,
            platform: entry.platform,
            snapshotDate: dateObj,
          },
        },
        select: { cnyPriceCents: true },
      });
      if (existingSnap && existingSnap.cnyPriceCents <= entry.cnyPriceCents) {
        continue;
      }

      await this.prisma.priceSnapshot.upsert({
        where: {
          productId_platform_snapshotDate: {
            productId: entry.productId,
            platform: entry.platform,
            snapshotDate: dateObj,
          },
        },
        update: {
          cnyPriceCents: entry.cnyPriceCents,
        },
        create: {
          productId: entry.productId,
          platform: entry.platform,
          cnyPriceCents: entry.cnyPriceCents,
          snapshotDate: dateObj,
        },
      });
      upserted += 1;
    }

    return upserted;
  }

  /**
   * 执行一次完整的价格同步 + 每日快照写入（带进程内锁与 Redis 分布式锁防重入）
   */
  async runScheduledSync(date: Date = new Date()): Promise<SnapshotRunSummary> {
    const runStartedAtMs = Date.now();
    const startedAt = new Date(runStartedAtMs).toISOString();
    const { dateStr } = normalizeSnapshotDate(date);

    if (this.isRunning) {
      return {
        startedAt,
        finishedAt: new Date().toISOString(),
        durationMs: 0,
        snapshotDate: dateStr,
        listingsChecked: 0,
        listingsUpdated: 0,
        snapshotsUpserted: 0,
        errors: 0,
        failureRate: 0,
        skipped: true,
        reason: '任务正在执行中',
      };
    }

    const lockToken = randomUUID();
    const acquired = await this.redisService.acquireLock(
      SNAPSHOT_LOCK_KEY,
      lockToken,
      SNAPSHOT_LOCK_TTL_SECONDS,
    );
    if (!acquired) {
      return {
        startedAt,
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - runStartedAtMs,
        snapshotDate: dateStr,
        listingsChecked: 0,
        listingsUpdated: 0,
        snapshotsUpserted: 0,
        errors: 0,
        failureRate: 0,
        skipped: true,
        reason: '未获取到分布式锁，其他实例正在执行',
      };
    }

    this.isRunning = true;
    let listingsChecked = 0;
    let listingsUpdated = 0;
    let discoveredMatched = 0;
    let discoveredPersisted = 0;
    let discoverAttempts = 0;
    let discoverRan = false;
    let snapshotsUpserted = 0;
    let errors = 0;
    let alerts: AlertEvaluationSummary | undefined;
    const runContext: SyncRunFailureContext = {
      byPlatform: {},
      byStage: {},
      lastError: null,
    };
    let currentStage: SnapshotSyncStage = 'scheduled_sync';

    try {
      if (this.adaptersService.hasConfiguredAdapter()) {
        const products = await this.prisma.toyProduct.findMany({
          select: { id: true, name: true, modelCode: true },
        });

        if (this.isDiscoverEnabled && this.offerClassifyService) {
          discoverRan = true;
          currentStage = 'discover';
          const limitPerPlatform = this.discoverLimitPerPlatform;
          const seenKeywords = new Set<string>();
          for (const product of products) {
            const keyword = buildDiscoverKeyword(product.name, product.modelCode);
            const dedupeKey = keyword.toLowerCase();
            if (!keyword || seenKeywords.has(dedupeKey)) {
              continue;
            }
            seenKeywords.add(dedupeKey);
            discoverAttempts += 1;
            const discoverStartedAtMs = Date.now();
            try {
              const report = await this.offerClassifyService.discoverAndClassify(
                keyword,
                limitPerPlatform,
                {
                  dryRun: false,
                  writeSnapshots: false,
                  now: date,
                },
              );
              discoveredMatched += report.matched.length;
              discoveredPersisted += report.persistedCount;
              this.recordStageSuccess('discover');
            } catch (error) {
              errors += 1;
              const durationMs = Date.now() - discoverStartedAtMs;
              const failedAt = new Date().toISOString();
              const sanitizedError = sanitizeErrorSummary(error);
              const stageStats = this.recordStageFailure(
                'discover',
                sanitizedError,
                failedAt,
                runContext,
              );
              this.logger.warn(
                `自动发现报价失败 stage=discover productId=${product.id} keyword="${keyword}" durationMs=${durationMs} consecutiveFailures=${stageStats.consecutiveFailures} error="${sanitizedError}"`,
              );
            }
          }
        }

        currentStage = 'sync_listings';
        for (const product of products) {
          const productStartedAtMs = Date.now();
          try {
            const result = await this.syncProductListingsInternal(product.id, runContext);
            listingsChecked += result.checked;
            listingsUpdated += result.updated;
            errors += result.errors;
          } catch (error) {
            errors += 1;
            const durationMs = Date.now() - productStartedAtMs;
            const failedAt = new Date().toISOString();
            const sanitizedError = sanitizeErrorSummary(error);
            const stageStats = this.recordStageFailure(
              'sync_listings',
              sanitizedError,
              failedAt,
              runContext,
            );
            this.logger.warn(
              `同步商品报价列表失败 stage=sync_listings productId=${product.id} durationMs=${durationMs} consecutiveFailures=${stageStats.consecutiveFailures} error="${sanitizedError}"`,
            );
          }
        }
      }

      currentStage = 'capture_snapshots';
      snapshotsUpserted = await this.captureDailySnapshots(date);
      this.recordStageSuccess('capture_snapshots');

      if (listingsUpdated > 0 || snapshotsUpserted > 0 || discoveredPersisted > 0) {
        currentStage = 'cache_invalidation';
        const cacheStartedAtMs = Date.now();
        try {
          await this.redisService.delByPrefix(SEARCH_CACHE_PREFIX);
          this.recordStageSuccess('cache_invalidation');
        } catch (error) {
          errors += 1;
          const durationMs = Date.now() - cacheStartedAtMs;
          const failedAt = new Date().toISOString();
          const sanitizedError = sanitizeErrorSummary(error);
          const stageStats = this.recordStageFailure(
            'cache_invalidation',
            sanitizedError,
            failedAt,
            runContext,
          );
          this.logger.warn(
            `清理搜索缓存失败 stage=cache_invalidation snapshotDate=${dateStr} durationMs=${durationMs} consecutiveFailures=${stageStats.consecutiveFailures} error="${sanitizedError}"`,
          );
        }
      }

      if (this.priceAlertsService) {
        currentStage = 'price_alerts';
        const alertsStartedAtMs = Date.now();
        try {
          alerts = await this.priceAlertsService.evaluateAndNotify(lockToken, date);
          this.recordStageSuccess('price_alerts');
        } catch (error) {
          errors += 1;
          const durationMs = Date.now() - alertsStartedAtMs;
          const failedAt = new Date().toISOString();
          const sanitizedError = sanitizeErrorSummary(error);
          const stageStats = this.recordStageFailure(
            'price_alerts',
            sanitizedError,
            failedAt,
            runContext,
          );
          this.logger.warn(
            `降价提醒评估失败 stage=price_alerts snapshotDate=${dateStr} durationMs=${durationMs} consecutiveFailures=${stageStats.consecutiveFailures} error="${sanitizedError}"`,
          );
        }
      }
    } catch (error) {
      const finishedAtMs = Date.now();
      const finishedAt = new Date(finishedAtMs).toISOString();
      const durationMs = finishedAtMs - runStartedAtMs;
      const sanitizedError = sanitizeErrorSummary(error);
      errors += 1;
      const fatalStage = currentStage;
      this.recordStageFailure(fatalStage, sanitizedError, finishedAt, runContext);
      if (fatalStage !== 'scheduled_sync') {
        this.recordStageFailure('scheduled_sync', sanitizedError, finishedAt);
      }

      this.totalRuns += 1;
      this.totalFailedRuns += 1;
      this.consecutiveFailures += 1;
      this.lastFailureAt = finishedAt;
      this.lastError = sanitizedError;

      const totalAttempts = Math.max(discoverAttempts + listingsChecked, errors);
      const failureRate =
        totalAttempts > 0 ? Math.min(1, Number((errors / totalAttempts).toFixed(4))) : 1;

      this.lastRun = {
        startedAt,
        finishedAt,
        durationMs,
        snapshotDate: dateStr,
        listingsChecked,
        listingsUpdated,
        snapshotsUpserted,
        ...(discoverRan ? { discoveredMatched, discoveredPersisted } : {}),
        errors,
        failureRate,
        failureBreakdown: {
          byPlatform: { ...runContext.byPlatform },
          byStage: { ...runContext.byStage },
        },
        skipped: false,
        reason: sanitizedError,
      };

      this.logger.error(
        `[SNAPSHOT_ALERT] type=scheduled_sync_fatal stage=${fatalStage} snapshotDate=${dateStr} durationMs=${durationMs} consecutiveFailures=${this.consecutiveFailures} errors=${errors} error="${sanitizedError}"`,
      );
      throw error;
    } finally {
      this.isRunning = false;
      try {
        await this.redisService.releaseLock(SNAPSHOT_LOCK_KEY, lockToken);
      } catch (releaseError) {
        const sanitizedError = sanitizeErrorSummary(releaseError);
        this.logger.warn(
          `释放分布式锁失败 stage=scheduled_sync snapshotDate=${dateStr} error="${sanitizedError}"`,
        );
      }
    }

    const finishedAtMs = Date.now();
    const finishedAt = new Date(finishedAtMs).toISOString();
    const durationMs = finishedAtMs - runStartedAtMs;
    const totalAttempts = discoverAttempts + listingsChecked;
    const denominator = totalAttempts > 0 ? totalAttempts : errors;
    const failureRate =
      errors > 0 && denominator > 0 ? Math.min(1, Number((errors / denominator).toFixed(4))) : 0;

    this.totalRuns += 1;
    if (errors === 0) {
      this.consecutiveFailures = 0;
      this.lastSuccessAt = finishedAt;
      for (const stage of ALL_SYNC_STAGES) {
        this.recordStageSuccess(stage);
      }
    } else {
      this.totalFailedRuns += 1;
      this.consecutiveFailures += 1;
      this.lastFailureAt = finishedAt;
      this.lastError = runContext.lastError ?? 'sync completed with errors';
      this.recordStageFailure('scheduled_sync', this.lastError, finishedAt);
    }

    const summary: SnapshotRunSummary = {
      startedAt,
      finishedAt,
      durationMs,
      snapshotDate: dateStr,
      listingsChecked,
      listingsUpdated,
      snapshotsUpserted,
      ...(discoverRan ? { discoveredMatched, discoveredPersisted } : {}),
      errors,
      failureRate,
      failureBreakdown: {
        byPlatform: { ...runContext.byPlatform },
        byStage: { ...runContext.byStage },
      },
      skipped: false,
      ...(alerts ? { alerts } : {}),
    };
    this.lastRun = summary;

    const failedPlatforms = Object.keys(runContext.byPlatform).join(',') || 'none';
    const failedStages = Object.keys(runContext.byStage).join(',') || 'none';
    const rateThreshold = this.runFailureRateAlertThreshold;
    const consecutiveThreshold = this.platformFailureAlertThreshold;

    if (errors > 0 && failureRate >= rateThreshold) {
      const alertLog = `[SNAPSHOT_ALERT] type=run_failure_rate_high stage=${failedStages} platforms=${failedPlatforms} snapshotDate=${dateStr} errors=${errors} attempts=${denominator} failureRate=${failureRate} threshold=${rateThreshold} consecutiveFailures=${this.consecutiveFailures} durationMs=${durationMs}`;
      if (failureRate >= 0.8 || this.consecutiveFailures >= consecutiveThreshold) {
        this.logger.error(alertLog);
      } else {
        this.logger.warn(alertLog);
      }
    } else if (this.consecutiveFailures >= consecutiveThreshold) {
      this.logger.error(
        `[SNAPSHOT_ALERT] type=run_consecutive_failures stage=${failedStages} platforms=${failedPlatforms} snapshotDate=${dateStr} errors=${errors} consecutiveFailures=${this.consecutiveFailures} threshold=${consecutiveThreshold} durationMs=${durationMs}`,
      );
    }

    this.logger.log(
      `价格快照任务完成 date=${dateStr} durationMs=${durationMs} checked=${listingsChecked} updated=${listingsUpdated} snapshots=${snapshotsUpserted}${discoverRan ? ` discoveredMatched=${discoveredMatched} discoveredPersisted=${discoveredPersisted}` : ''} errors=${errors} failureRate=${failureRate}`,
    );
    return summary;
  }
}
