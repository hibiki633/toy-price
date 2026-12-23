import { Injectable, Logger } from '@nestjs/common';
import { PlatformCode } from '@toy-price/api-types';
import { MockAdapter } from './mock.adapter';
import { filterAndDedupeOffers, type OfferFilterOptions } from './offer-filter';
import { PddAdapter } from './pdd.adapter';
import type {
  NormalizedOffer,
  OfferPromotionJump,
  PlatformAdapter,
} from './platform-adapter.interface';
import { TaobaoAdapter } from './taobao.adapter';

/** 跨平台适配器注册与调度服务 */
@Injectable()
export class AdaptersService {
  private readonly logger = new Logger(AdaptersService.name);
  private readonly adapters: Map<PlatformCode, PlatformAdapter>;

  constructor(
    private readonly taobaoAdapter: TaobaoAdapter,
    private readonly pddAdapter: PddAdapter,
    private readonly mockAdapter: MockAdapter,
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
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`平台 ${platform} 拉取商品 ${externalItemId} 失败: ${message}`);
      return null;
    }
  }

  /** 按平台与外部商品 ID 按需生成推广跳转参数（未配置、不支持或异常时返回 null） */
  async generateOfferJump(
    platform: PlatformCode,
    externalItemId: string,
  ): Promise<OfferPromotionJump | null> {
    const adapter = this.adapters.get(platform);
    if (!adapter || !adapter.isConfigured || typeof adapter.generatePromotionJump !== 'function') {
      return null;
    }

    try {
      return await adapter.generatePromotionJump(externalItemId);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`平台 ${platform} 生成商品 ${externalItemId} 推广跳转失败: ${message}`);
      return null;
    }
  }

  /** 并行检索已配置平台原始报价（不执行 L0 过滤；单平台失败不影响其他平台；均未配置时回退 MockAdapter） */
  async searchAllRaw(keyword: string, limitPerPlatform = 5): Promise<NormalizedOffer[]> {
    const activeAdapters = Array.from(this.adapters.values()).filter((a) => a.isConfigured);
    if (activeAdapters.length === 0) {
      return this.mockAdapter.searchByKeyword(keyword, limitPerPlatform);
    }

    const settled = await Promise.allSettled(
      activeAdapters.map((adapter) => adapter.searchByKeyword(keyword, limitPerPlatform)),
    );

    const offers: NormalizedOffer[] = [];
    settled.forEach((result, idx) => {
      const adapter = activeAdapters[idx];
      if (result.status === 'fulfilled') {
        offers.push(...result.value);
      } else {
        const message =
          result.reason instanceof Error ? result.reason.message : String(result.reason);
        this.logger.warn(`平台 ${adapter?.platform ?? 'UNKNOWN'} 检索失败: ${message}`);
      }
    });

    return offers;
  }

  /** 并行检索已配置平台并执行 L0 过滤去重（单平台失败不影响其他平台；均未配置时回退 MockAdapter） */
  async searchAll(
    keyword: string,
    limitPerPlatform = 5,
    filterOptions?: OfferFilterOptions,
  ): Promise<NormalizedOffer[]> {
    const offers = await this.searchAllRaw(keyword, limitPerPlatform);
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
