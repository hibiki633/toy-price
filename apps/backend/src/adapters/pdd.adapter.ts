import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CurrencyCode, ItemCondition, JumpType, PlatformCode } from '@toy-price/api-types';
import { normalizeHttpImageUrl } from './image-url.util';
import type {
  NormalizedOffer,
  OfferPromotionJump,
  PlatformAdapter,
} from './platform-adapter.interface';

export { normalizeHttpImageUrl };

const DEFAULT_PDD_API_URL = 'https://gw-api.pinduoduo.com/api/router';
const DEFAULT_TIMEOUT_MS = 8000;
const DEFAULT_PDD_CUSTOM_PARAMETERS = '{"uid":"toy-price"}';

interface PddGoodsItem {
  goods_sign?: string;
  goods_id?: string | number;
  goods_name?: string;
  mall_name?: string;
  min_group_price?: number;
  min_normal_price?: number;
  coupon_discount?: number;
  has_coupon?: boolean;
  goods_thumbnail_url?: string;
  goods_image_url?: string;
}

interface PddErrorResponse {
  error_code?: number;
  error_msg?: string;
  sub_code?: string;
  sub_msg?: string;
}

interface PddApiResponse {
  error_response?: PddErrorResponse;
  goods_search_response?: {
    goods_list?: PddGoodsItem[];
  };
  goods_detail_response?: {
    goods_details?: PddGoodsItem[];
  };
  goods_promotion_url_generate_response?: {
    goods_promotion_url_list?: Array<{
      url?: string;
      short_url?: string;
      mobile_url?: string;
      mobile_short_url?: string;
      we_app_info?: {
        app_id?: string;
        page_path?: string;
      };
    }>;
  };
}

/**
 * 计算拼多多开放平台（多多进宝）MD5 签名
 * 算法：client_secret + 按键名 ASCII 升序拼接的 key+value + client_secret，取 MD5 大写十六进制
 */
export function signPddParams(params: Record<string, string>, clientSecret: string): string {
  const sortedKeys = Object.keys(params)
    .filter((key) => key !== 'sign' && params[key] !== undefined && params[key] !== '')
    .sort();
  let raw = clientSecret;
  for (const key of sortedKeys) {
    raw += `${key}${params[key]}`;
  }
  raw += clientSecret;
  return createHash('md5').update(raw, 'utf8').digest('hex').toUpperCase();
}

/**
 * 将拼多多多多进宝返回的商品节点归一化为标准报价
 * 注意：拼多多 API 价格字段单位本身为“分”
 */
export function mapPddItemToOffer(item: PddGoodsItem): NormalizedOffer | null {
  const rawId = item.goods_sign ?? item.goods_id;
  if (rawId === undefined || rawId === null || String(rawId).trim() === '') {
    return null;
  }

  const groupPriceCents = Number(item.min_group_price ?? item.min_normal_price ?? 0);
  if (!Number.isFinite(groupPriceCents) || groupPriceCents <= 0) {
    return null;
  }

  const couponDiscountCents = Number(item.coupon_discount ?? 0);
  const finalPriceCents =
    Number.isFinite(couponDiscountCents) && couponDiscountCents > 0
      ? Math.max(1, Math.round(groupPriceCents - couponDiscountCents))
      : Math.round(groupPriceCents);

  const externalItemId = String(rawId);
  const jumpPayload = item.goods_sign
    ? `pages/goods/detail?goods_sign=${encodeURIComponent(item.goods_sign)}`
    : `pages/goods/detail?goods_id=${encodeURIComponent(externalItemId)}`;
  const imageUrl =
    normalizeHttpImageUrl(item.goods_image_url) ?? normalizeHttpImageUrl(item.goods_thumbnail_url);

  return {
    platform: PlatformCode.PINDUODUO,
    externalItemId,
    title: item.goods_name?.trim() || `拼多多商品 ${externalItemId}`,
    ...(item.mall_name ? { shopName: item.mall_name.trim() } : {}),
    condition: ItemCondition.NEW,
    currency: CurrencyCode.CNY,
    originalPriceAmount: finalPriceCents,
    inStock: true,
    jumpType: JumpType.MINI_PROGRAM,
    jumpPayload,
    ...(imageUrl ? { imageUrl } : {}),
  };
}

/**
 * 拼多多适配器（对接多多进宝官方 API：pdd.ddk.goods.search / pdd.ddk.goods.detail）
 * 配置 PDD_CLIENT_ID 与 PDD_CLIENT_SECRET 后启用真实调用
 */
@Injectable()
export class PddAdapter implements PlatformAdapter {
  readonly platform = PlatformCode.PINDUODUO;
  private readonly logger = new Logger(PddAdapter.name);

  constructor(private readonly configService: ConfigService) {}

  get isConfigured(): boolean {
    const clientId = this.configService.get<string>('PDD_CLIENT_ID');
    const secret = this.configService.get<string>('PDD_CLIENT_SECRET');
    return Boolean(clientId && secret);
  }

  async searchByKeyword(keyword: string, limit = 10): Promise<NormalizedOffer[]> {
    const normalizedKeyword = keyword.trim();
    if (!normalizedKeyword) {
      return [];
    }
    const safeLimit = Number.isFinite(limit) ? Math.floor(limit) : 10;
    if (safeLimit <= 0) {
      return [];
    }
    if (!this.isConfigured) {
      this.logger.debug(`PddAdapter 未配置凭据，跳过关键词检索: ${normalizedKeyword}`);
      return [];
    }

    const pid = this.configService.get<string>('PDD_PID')?.trim();
    const customParameters =
      this.configService.get<string>('PDD_CUSTOM_PARAMETERS')?.trim() ||
      DEFAULT_PDD_CUSTOM_PARAMETERS;
    const businessParams: Record<string, string> = {
      keyword: normalizedKeyword,
      page: '1',
      // 拼多多 pdd.ddk.goods.search 要求 page_size 取值范围为 10-100
      page_size: String(Math.min(Math.max(safeLimit, 10), 100)),
      ...(pid ? { pid, custom_parameters: customParameters } : {}),
    };

    const data = await this.request('pdd.ddk.goods.search', businessParams);
    const items = data?.goods_search_response?.goods_list ?? [];
    return items
      .map(mapPddItemToOffer)
      .filter((offer): offer is NormalizedOffer => offer !== null)
      .slice(0, safeLimit);
  }

  async fetchByExternalId(externalItemId: string): Promise<NormalizedOffer | null> {
    const normalizedId = externalItemId.trim();
    if (!normalizedId) {
      return null;
    }
    if (!this.isConfigured) {
      this.logger.debug(`PddAdapter 未配置凭据，跳过商品查询: ${normalizedId}`);
      return null;
    }

    const pid = this.configService.get<string>('PDD_PID')?.trim();
    const customParameters =
      this.configService.get<string>('PDD_CUSTOM_PARAMETERS')?.trim() ||
      DEFAULT_PDD_CUSTOM_PARAMETERS;
    const isNumericId = /^\d+$/.test(normalizedId);
    const businessParams: Record<string, string> = {
      ...(isNumericId
        ? { goods_id_list: JSON.stringify([normalizedId]) }
        : { goods_sign: normalizedId }),
      ...(pid ? { pid, custom_parameters: customParameters } : {}),
    };

    const data = await this.request('pdd.ddk.goods.detail', businessParams);
    const items = data?.goods_detail_response?.goods_details ?? [];
    const first = items[0];
    return first ? mapPddItemToOffer(first) : null;
  }

  async generatePromotionJump(externalItemId: string): Promise<OfferPromotionJump | null> {
    const normalizedId = externalItemId.trim();
    if (!this.isConfigured) {
      this.logger.debug(`PddAdapter 未配置凭据，跳过推广转链: ${normalizedId}`);
      return null;
    }
    if (!normalizedId || /^\d+$/.test(normalizedId)) {
      this.logger.debug(`PddAdapter 跳过无效或纯数字老 ID 推广转链: ${normalizedId}`);
      return null;
    }

    const pid = this.configService.get<string>('PDD_PID')?.trim();
    if (!pid) {
      this.logger.debug(`PddAdapter 未配置 PDD_PID，跳过推广转链: ${normalizedId}`);
      return null;
    }

    const customParameters =
      this.configService.get<string>('PDD_CUSTOM_PARAMETERS')?.trim() ||
      DEFAULT_PDD_CUSTOM_PARAMETERS;
    const businessParams: Record<string, string> = {
      p_id: pid,
      goods_sign_list: JSON.stringify([normalizedId]),
      generate_we_app: 'true',
      generate_short_url: 'true',
      custom_parameters: customParameters,
    };

    const data = await this.request('pdd.ddk.goods.promotion.url.generate', businessParams);
    const first = data?.goods_promotion_url_generate_response?.goods_promotion_url_list?.[0];
    if (!first) {
      return null;
    }

    const appId = first.we_app_info?.app_id?.trim();
    const path = first.we_app_info?.page_path?.trim();
    const miniProgram = appId && path ? { appId, path } : undefined;
    const fallbackUrl = [first.short_url, first.mobile_short_url, first.url, first.mobile_url]
      .find((u): u is string => typeof u === 'string' && /^https?:\/\/\S+/i.test(u.trim()))
      ?.trim();

    if (!miniProgram && !fallbackUrl) {
      return null;
    }

    return {
      ...(miniProgram ? { miniProgram } : {}),
      ...(fallbackUrl ? { fallbackUrl } : {}),
    };
  }

  private async request(
    type: string,
    businessParams: Record<string, string>,
  ): Promise<PddApiResponse | null> {
    const clientId = this.configService.get<string>('PDD_CLIENT_ID') ?? '';
    const clientSecret = this.configService.get<string>('PDD_CLIENT_SECRET') ?? '';
    const apiUrl = this.configService.get<string>('PDD_API_URL')?.trim() || DEFAULT_PDD_API_URL;
    const timeoutMs = Number(
      this.configService.get<string | number>('PDD_TIMEOUT_MS', DEFAULT_TIMEOUT_MS),
    );

    const params: Record<string, string> = {
      type,
      client_id: clientId,
      timestamp: String(Math.floor(Date.now() / 1000)),
      data_type: 'JSON',
      version: 'V1',
      ...businessParams,
    };
    params.sign = signPddParams(params, clientSecret);

    try {
      const response = await fetch(apiUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded;charset=utf-8' },
        body: new URLSearchParams(params).toString(),
        signal: AbortSignal.timeout(
          Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS,
        ),
      });

      if (!response.ok) {
        this.logger.warn(`PDD API HTTP ${response.status} (${type})`);
        return null;
      }

      const payload = (await response.json()) as PddApiResponse;
      if (payload.error_response) {
        const err = payload.error_response;
        this.logger.warn(
          `PDD API 错误 (${type}): [${err.error_code ?? ''}/${err.sub_code ?? ''}] ${err.sub_msg ?? err.error_msg ?? '未知错误'}`,
        );
        return null;
      }
      return payload;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`PDD API 请求失败 (${type}): ${message}`);
      return null;
    }
  }
}
