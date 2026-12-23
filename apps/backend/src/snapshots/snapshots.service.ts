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
const SNAPSHOT_LOCK_KEY = 'snapshots:sync:lock';
const SNAPSHOT_LOCK_TTL_SECONDS = 300;
const SEARCH_CACHE_PREFIX = 'products:search:';
const DISCOVER_SCALE_TOKEN_REGEX = /(?<!\d)1\s*[/／]\s*(?:144|100|60|72|48|12)(?!\d)/g;
const BOX_SET_KEYWORD_REGEX = /(?:端盒|整盒|整端)/;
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

export interface SnapshotRunSummary {
  startedAt: string;
  finishedAt: string;
  snapshotDate: string;
  listingsChecked: number;
  listingsUpdated: number;
  snapshotsUpserted: number;
  discoveredMatched?: number;
  discoveredPersisted?: number;
  errors: number;
  skipped: boolean;
  reason?: string;
  alerts?: AlertEvaluationSummary;
}

export interface SnapshotsStatusDto {
  enabled: boolean;
  discoverEnabled: boolean;
  intervalMs: number;
  isRunning: boolean;
  adapters: Array<{ platform: PlatformCode; configured: boolean }>;
  lastRun: SnapshotRunSummary | null;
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

  onModuleInit(): void {
    if (!this.isEnabled) {
      this.logger.log('定时价格快照任务未启用（SNAPSHOT_SYNC_ENABLED != true）');
      return;
    }

    this.logger.log(`定时价格快照任务已启动，间隔 ${this.intervalMs}ms`);
    this.timer = setInterval(() => {
      void this.runScheduledSync().catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(`定时价格快照任务异常: ${message}`);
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

  getStatus(): SnapshotsStatusDto {
    return {
      enabled: this.isEnabled,
      discoverEnabled: this.isDiscoverEnabled,
      intervalMs: this.intervalMs,
      isRunning: this.isRunning,
      adapters: this.adaptersService.getStatus(),
      lastRun: this.lastRun,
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
    const listings = await this.prisma.platformListing.findMany({
      where: { productId },
    });

    let checked = 0;
    let updated = 0;
    let errors = 0;

    for (const listing of listings) {
      const platform = listing.platform as PlatformCode;
      const adapter = this.adaptersService.getAdapter(platform);
      if (!adapter || !adapter.isConfigured) {
        continue;
      }

      checked += 1;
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
      } catch (error) {
        errors += 1;
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          `刷新报价失败 productId=${productId} platform=${platform} externalItemId=${listing.externalItemId}: ${message}`,
        );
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
    const startedAt = new Date().toISOString();
    const { dateStr } = normalizeSnapshotDate(date);

    if (this.isRunning) {
      return {
        startedAt,
        finishedAt: new Date().toISOString(),
        snapshotDate: dateStr,
        listingsChecked: 0,
        listingsUpdated: 0,
        snapshotsUpserted: 0,
        errors: 0,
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
        snapshotDate: dateStr,
        listingsChecked: 0,
        listingsUpdated: 0,
        snapshotsUpserted: 0,
        errors: 0,
        skipped: true,
        reason: '未获取到分布式锁，其他实例正在执行',
      };
    }

    this.isRunning = true;
    let listingsChecked = 0;
    let listingsUpdated = 0;
    let discoveredMatched = 0;
    let discoveredPersisted = 0;
    let discoverRan = false;
    let snapshotsUpserted: number;
    let errors = 0;
    let alerts: AlertEvaluationSummary | undefined;

    try {
      if (this.adaptersService.hasConfiguredAdapter()) {
        const products = await this.prisma.toyProduct.findMany({
          select: { id: true, name: true, modelCode: true },
        });

        if (this.isDiscoverEnabled && this.offerClassifyService) {
          discoverRan = true;
          const limitPerPlatform = this.discoverLimitPerPlatform;
          const seenKeywords = new Set<string>();
          for (const product of products) {
            const keyword = buildDiscoverKeyword(product.name, product.modelCode);
            const dedupeKey = keyword.toLowerCase();
            if (!keyword || seenKeywords.has(dedupeKey)) {
              continue;
            }
            seenKeywords.add(dedupeKey);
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
            } catch (error) {
              errors += 1;
              const message = error instanceof Error ? error.message : String(error);
              this.logger.warn(
                `自动发现报价失败 productId=${product.id} keyword=${keyword}: ${message}`,
              );
            }
          }
        }

        for (const product of products) {
          const result = await this.syncProductListings(product.id);
          listingsChecked += result.checked;
          listingsUpdated += result.updated;
          errors += result.errors;
        }
      }

      snapshotsUpserted = await this.captureDailySnapshots(date);

      if (listingsUpdated > 0 || snapshotsUpserted > 0 || discoveredPersisted > 0) {
        await this.redisService.delByPrefix(SEARCH_CACHE_PREFIX);
      }

      if (this.priceAlertsService) {
        alerts = await this.priceAlertsService.evaluateAndNotify(lockToken, date);
      }
    } finally {
      this.isRunning = false;
      await this.redisService.releaseLock(SNAPSHOT_LOCK_KEY, lockToken);
    }

    const summary: SnapshotRunSummary = {
      startedAt,
      finishedAt: new Date().toISOString(),
      snapshotDate: dateStr,
      listingsChecked,
      listingsUpdated,
      snapshotsUpserted,
      ...(discoverRan ? { discoveredMatched, discoveredPersisted } : {}),
      errors,
      skipped: false,
      ...(alerts ? { alerts } : {}),
    };
    this.lastRun = summary;
    this.logger.log(
      `价格快照任务完成 date=${dateStr} checked=${listingsChecked} updated=${listingsUpdated} snapshots=${snapshotsUpserted}${discoverRan ? ` discoveredMatched=${discoveredMatched} discoveredPersisted=${discoveredPersisted}` : ''} errors=${errors}`,
    );
    return summary;
  }
}
