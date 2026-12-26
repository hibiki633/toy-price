import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PlatformCode } from '@toy-price/api-types';
import { sanitizeErrorSummary } from '../common/error-sanitize.util';
import { MockAdapter } from './mock.adapter';
import { filterAndDedupeOffers, type OfferFilterOptions } from './offer-filter';
import { PddAdapter } from './pdd.adapter';
import type {
  AdapterFetchResult,
  AdapterSearchOptions,
  AdapterSearchResult,
  NormalizedOffer,
  OfferPromotionJump,
  PlatformAdapter,
  PlatformSearchStat,
  SearchAllOptions,
  SearchAllRawResult,
} from './platform-adapter.interface';
import { TaobaoAdapter } from './taobao.adapter';

function inferAdapterErrorCode(reason: unknown): string {
  if (reason && typeof reason === 'object') {
    const record = reason as { code?: unknown; errorCode?: unknown; name?: unknown };
    if (typeof record.errorCode === 'string' && record.errorCode.trim()) {
      return record.errorCode.trim().toUpperCase();
    }
    if (record.name === 'TimeoutError' || record.name === 'AbortError') {
      return 'TIMEOUT';
    }
    if (typeof record.code === 'string' && record.code.trim()) {
      const normalized = record.code.trim().toUpperCase();
      if (normalized === 'ETIMEDOUT' || normalized === 'UND_ERR_CONNECT_TIMEOUT') {
        return 'TIMEOUT';
      }
      if (/^(ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|UND_ERR_SOCKET)$/.test(normalized)) {
        return 'NETWORK_ERROR';
      }
      return normalized;
    }
  }
  const message = reason instanceof Error ? reason.message : String(reason ?? '');
  if (/429|rate[_\s-]?limit|qps|too\s+many\s+requests|限流|频次|频率/i.test(message)) {
    return 'RATE_LIMIT';
  }
  if (/timeout|timed\s*out|aborted/i.test(message)) {
    return 'TIMEOUT';
  }
  return 'ADAPTER_ERROR';
}

function normalizePlatformLimit(
  platform: PlatformCode,
  defaultLimit: number,
  options?: SearchAllOptions,
): number {
  const override = options?.limitByPlatform?.[platform];
  const candidate = override !== undefined ? override : defaultLimit;
  if (!Number.isFinite(candidate)) {
    return Math.max(0, Math.floor(defaultLimit));
  }
  return Math.max(0, Math.floor(candidate));
}

/** 跨平台适配器注册与调度服务 */
@Injectable()
export class AdaptersService {
  private readonly logger = new Logger(AdaptersService.name);
  private readonly adapters: Map<PlatformCode, PlatformAdapter>;

  constructor(
    private readonly taobaoAdapter: TaobaoAdapter,
    private readonly pddAdapter: PddAdapter,
    private readonly mockAdapter: MockAdapter,
    @Optional() private readonly configService?: ConfigService,
  ) {
    this.adapters = new Map<PlatformCode, PlatformAdapter>([
      [PlatformCode.TAOBAO, this.taobaoAdapter],
      [PlatformCode.PINDUODUO, this.pddAdapter],
    ]);
  }

  /** 获取平台适配器状态列表（用于管理/健康检查） */
  getStatus(): Array<{ platform: PlatformCode; configured: boolean }> {
    return Array.from(this.adapters.entries()).map(([platform, adapter]) => ({
      platform,
      configured: adapter.isConfigured,
    }));
  }

  /** 获取指定平台的适配器实例 */
  getAdapter(platform: PlatformCode): PlatformAdapter | undefined {
    return this.adapters.get(platform);
  }

  /** 判断是否至少有一个真实平台适配器已配置 */
  hasConfiguredAdapter(): boolean {
    return Array.from(this.adapters.values()).some((adapter) => adapter.isConfigured);
  }

  /** 按外部商品 ID 拉取单个平台最新报价（未配置或异常时返回 null） */
  async fetchByExternalId(
    platform: PlatformCode,
    externalItemId: string,
  ): Promise<NormalizedOffer | null> {
    const adapter = this.adapters.get(platform);
    if (!adapter || !adapter.isConfigured) {
      return null;
    }

    try {
      return await adapter.fetchByExternalId(externalItemId);
    } catch (error) {
      const message = sanitizeErrorSummary(error);
      this.logger.warn(`平台 ${platform} 拉取商品 ${externalItemId} 失败: ${message}`);
      return null;
    }
  }

  /**
   * 按外部商品 ID 拉取单个平台最新报价并返回结构化状态（区分正常命中、未找到/已下架、上游异常与跳过）
   */
  async fetchByExternalIdWithMeta(
    platform: PlatformCode,
    externalItemId: string,
  ): Promise<AdapterFetchResult> {
    const adapter = this.adapters.get(platform);
    if (!adapter || !adapter.isConfigured) {
      return { status: 'skipped', offer: null, errorCode: 'NOT_CONFIGURED' };
    }

    try {
      if (typeof adapter.fetchByExternalIdWithMeta === 'function') {
        return await adapter.fetchByExternalIdWithMeta(externalItemId);
      }
      const offer = await adapter.fetchByExternalId(externalItemId);
      return offer ? { status: 'ok', offer } : { status: 'not_found', offer: null };
    } catch (error) {
      const errorCode = inferAdapterErrorCode(error);
      const errorMessage = sanitizeErrorSummary(error);
      this.logger.warn(
        `平台 ${platform} 拉取商品 ${externalItemId} 失败 code=${errorCode}: ${errorMessage}`,
      );
      return {
        status: 'error',
        offer: null,
        errorCode,
        errorMessage,
      };
    }
  }

  /** 按平台与目标标识（如拼多多 goods_sign / 淘宝联盟推广 URL）按需生成推广跳转参数（未配置、不支持或异常时返回 null） */
  async generateOfferJump(
    platform: PlatformCode,
    target: string,
  ): Promise<OfferPromotionJump | null> {
    const adapter = this.adapters.get(platform);
    if (!adapter || !adapter.isConfigured || typeof adapter.generatePromotionJump !== 'function') {
      return null;
    }

    try {
      return await adapter.generatePromotionJump(target);
    } catch (error) {
      const message = sanitizeErrorSummary(error);
      this.logger.warn(`平台 ${platform} 生成推广跳转失败: ${message}`);
      return null;
    }
  }

  /**
   * 按单平台执行一次原始关键词检索（支持分页 page / 拼多多游标 listId，并返回上游分页元数据）
   */
  async searchPlatformRawWithStats(
    platform: PlatformCode,
    keyword: string,
    limit = 5,
    options?: AdapterSearchOptions,
  ): Promise<AdapterSearchResult> {
    const adapter = this.adapters.get(platform);
    if (!adapter || !adapter.isConfigured) {
      return {
        offers: [],
        stat: {
          platform,
          status: 'skipped',
          rawCount: 0,
          durationMs: 0,
          retryCount: 0,
          errorCode: 'NOT_CONFIGURED',
        },
      };
    }

    const effectiveLimit = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0;
    if (effectiveLimit <= 0) {
      return {
        offers: [],
        stat: {
          platform,
          status: 'skipped',
          rawCount: 0,
          durationMs: 0,
          retryCount: 0,
          errorCode: 'LIMIT_ZERO',
        },
      };
    }

    const startedAtMs = Date.now();
    try {
      const value: AdapterSearchResult =
        typeof adapter.searchByKeywordWithMeta === 'function'
          ? await adapter.searchByKeywordWithMeta(keyword, effectiveLimit, options)
          : await adapter.searchByKeyword(keyword, effectiveLimit, options).then((offers) => ({
              offers,
              stat: {
                platform,
                status: 'ok' as const,
                rawCount: offers.length,
                upstreamRawCount: offers.length,
                durationMs: Math.max(0, Date.now() - startedAtMs),
                retryCount: 0,
              },
            }));

      const platformOffers = Array.isArray(value.offers) ? value.offers : [];
      const rawStat = value.stat;
      const sanitizedMessage = rawStat.errorMessage
        ? sanitizeErrorSummary(rawStat.errorMessage)
        : undefined;
      return {
        offers: platformOffers,
        stat: {
          platform,
          status: rawStat.status,
          rawCount: Number.isFinite(rawStat.rawCount) ? rawStat.rawCount : platformOffers.length,
          durationMs: Number.isFinite(rawStat.durationMs)
            ? Math.max(0, rawStat.durationMs)
            : Math.max(0, Date.now() - startedAtMs),
          retryCount: Number.isFinite(rawStat.retryCount) ? Math.max(0, rawStat.retryCount) : 0,
          ...(rawStat.errorCode ? { errorCode: rawStat.errorCode } : {}),
          ...(sanitizedMessage ? { errorMessage: sanitizedMessage } : {}),
          ...(typeof rawStat.upstreamRawCount === 'number' &&
          Number.isFinite(rawStat.upstreamRawCount)
            ? { upstreamRawCount: rawStat.upstreamRawCount }
            : {}),
          ...(rawStat.listId ? { listId: rawStat.listId } : {}),
          ...(rawStat.searchId ? { searchId: rawStat.searchId } : {}),
          ...(typeof rawStat.totalCount === 'number' && Number.isFinite(rawStat.totalCount)
            ? { totalCount: rawStat.totalCount }
            : {}),
          ...(typeof rawStat.hasMore === 'boolean' ? { hasMore: rawStat.hasMore } : {}),
        },
      };
    } catch (error) {
      const durationMs = Math.max(0, Date.now() - startedAtMs);
      const errorCode = inferAdapterErrorCode(error);
      const errorMessage = sanitizeErrorSummary(error);
      this.logger.warn(
        `平台 ${platform} 检索失败 code=${errorCode} durationMs=${durationMs}: ${errorMessage}`,
      );
      return {
        offers: [],
        stat: {
          platform,
          status: 'error',
          rawCount: 0,
          durationMs,
          retryCount: 0,
          errorCode,
          errorMessage,
        },
      };
    }
  }

  /**
   * 并行检索已配置平台原始报价并返回按平台可观测统计（不执行 L0 过滤；单平台失败不影响其他平台；均未配置时回退 MockAdapter）
   */
  async searchAllRawWithStats(
    keyword: string,
    limitPerPlatform = 5,
    options?: SearchAllOptions,
  ): Promise<SearchAllRawResult> {
    const byPlatform: Partial<Record<PlatformCode, PlatformSearchStat>> = {};
    const entries = Array.from(this.adapters.entries());
    const configuredEntries = entries.filter(([, adapter]) => adapter.isConfigured);

    if (configuredEntries.length === 0) {
      for (const [platform] of entries) {
        byPlatform[platform] = {
          platform,
          status: 'skipped',
          rawCount: 0,
          durationMs: 0,
          retryCount: 0,
          errorCode: 'NOT_CONFIGURED',
        };
      }
      const rawNodeEnv = this.configService
        ? this.configService.get<string>('NODE_ENV', 'development')
        : process.env.NODE_ENV;
      const nodeEnv = (rawNodeEnv ?? 'development').trim().toLowerCase();
      if (nodeEnv === 'production') {
        this.logger.warn('未配置任何真实平台适配器，生产环境禁止回退 MockAdapter，返回空报价结果');
        return { offers: [], byPlatform };
      }
      const mockOffers = await this.mockAdapter.searchByKeyword(keyword, limitPerPlatform);
      return { offers: mockOffers, byPlatform };
    }

    const activeTasks: Array<{
      platform: PlatformCode;
      startedAtMs: number;
      promise: Promise<AdapterSearchResult>;
    }> = [];

    for (const [platform, adapter] of entries) {
      if (!adapter.isConfigured) {
        byPlatform[platform] = {
          platform,
          status: 'skipped',
          rawCount: 0,
          durationMs: 0,
          retryCount: 0,
          errorCode: 'NOT_CONFIGURED',
        };
        continue;
      }

      const effectiveLimit = normalizePlatformLimit(platform, limitPerPlatform, options);
      if (effectiveLimit <= 0) {
        byPlatform[platform] = {
          platform,
          status: 'skipped',
          rawCount: 0,
          durationMs: 0,
          retryCount: 0,
          errorCode: 'LIMIT_ZERO',
        };
        continue;
      }

      const startedAtMs = Date.now();
      const promise: Promise<AdapterSearchResult> =
        typeof adapter.searchByKeywordWithMeta === 'function'
          ? adapter.searchByKeywordWithMeta(keyword, effectiveLimit)
          : adapter.searchByKeyword(keyword, effectiveLimit).then((offers) => ({
              offers,
              stat: {
                platform,
                status: 'ok' as const,
                rawCount: offers.length,
                durationMs: Math.max(0, Date.now() - startedAtMs),
                retryCount: 0,
              },
            }));

      activeTasks.push({ platform, startedAtMs, promise });
    }

    const settled = await Promise.allSettled(activeTasks.map((task) => task.promise));
    const offers: NormalizedOffer[] = [];

    settled.forEach((result, idx) => {
      const task = activeTasks[idx];
      if (!task) {
        return;
      }
      const { platform, startedAtMs } = task;
      if (result.status === 'fulfilled') {
        const value = result.value;
        const platformOffers = Array.isArray(value.offers) ? value.offers : [];
        offers.push(...platformOffers);

        const rawStat = value.stat;
        const sanitizedMessage = rawStat.errorMessage
          ? sanitizeErrorSummary(rawStat.errorMessage)
          : undefined;
        byPlatform[platform] = {
          platform,
          status: rawStat.status,
          rawCount: Number.isFinite(rawStat.rawCount) ? rawStat.rawCount : platformOffers.length,
          durationMs: Number.isFinite(rawStat.durationMs)
            ? Math.max(0, rawStat.durationMs)
            : Math.max(0, Date.now() - startedAtMs),
          retryCount: Number.isFinite(rawStat.retryCount) ? Math.max(0, rawStat.retryCount) : 0,
          ...(rawStat.errorCode ? { errorCode: rawStat.errorCode } : {}),
          ...(sanitizedMessage ? { errorMessage: sanitizedMessage } : {}),
          ...(typeof rawStat.upstreamRawCount === 'number' &&
          Number.isFinite(rawStat.upstreamRawCount)
            ? { upstreamRawCount: rawStat.upstreamRawCount }
            : {}),
          ...(rawStat.listId ? { listId: rawStat.listId } : {}),
          ...(rawStat.searchId ? { searchId: rawStat.searchId } : {}),
          ...(typeof rawStat.totalCount === 'number' && Number.isFinite(rawStat.totalCount)
            ? { totalCount: rawStat.totalCount }
            : {}),
          ...(typeof rawStat.hasMore === 'boolean' ? { hasMore: rawStat.hasMore } : {}),
        };
      } else {
        const durationMs = Math.max(0, Date.now() - startedAtMs);
        const errorCode = inferAdapterErrorCode(result.reason);
        const errorMessage = sanitizeErrorSummary(result.reason);
        byPlatform[platform] = {
          platform,
          status: 'error',
          rawCount: 0,
          durationMs,
          retryCount: 0,
          errorCode,
          errorMessage,
        };
        this.logger.warn(
          `平台 ${platform} 检索失败 code=${errorCode} durationMs=${durationMs}: ${errorMessage}`,
        );
      }
    });

    return { offers, byPlatform };
  }

  /** 并行检索已配置平台原始报价（不执行 L0 过滤；单平台失败不影响其他平台；均未配置时回退 MockAdapter） */
  async searchAllRaw(
    keyword: string,
    limitPerPlatform = 5,
    options?: SearchAllOptions,
  ): Promise<NormalizedOffer[]> {
    const { offers } = await this.searchAllRawWithStats(keyword, limitPerPlatform, options);
    return offers;
  }

  /** 并行检索已配置平台并执行 L0 过滤去重（单平台失败不影响其他平台；均未配置时回退 MockAdapter） */
  async searchAll(
    keyword: string,
    limitPerPlatform = 5,
    filterOptions?: OfferFilterOptions,
    searchOptions?: SearchAllOptions,
  ): Promise<NormalizedOffer[]> {
    const offers = await this.searchAllRaw(keyword, limitPerPlatform, searchOptions);
    if (!this.hasConfiguredAdapter()) {
      return offers;
    }

    const { kept, rejected } = filterAndDedupeOffers(offers, filterOptions);
    if (rejected.length > 0) {
      this.logger.debug(`已过滤 ${rejected.length} 条异常/非本体/重复报价`);
    }
    return kept;
  }
}
