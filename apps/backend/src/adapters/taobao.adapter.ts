import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CurrencyCode, ItemCondition, JumpType, PlatformCode } from '@toy-price/api-types';
import { yuanToCents } from '@toy-price/shared';
import { normalizeHttpImageUrl } from './image-url.util';
import type { NormalizedOffer, PlatformAdapter } from './platform-adapter.interface';

const DEFAULT_TAOBAO_API_URL = 'https://eco.taobao.com/router/rest';
const DEFAULT_TIMEOUT_MS = 8000;

interface TaobaoMaterialItem {
  item_id?: string | number;
  num_iid?: string | number;
  title?: string;
  shop_title?: string;
  nick?: string;
  zk_final_price?: string;
  reserve_price?: string;
  coupon_amount?: string | number;
  coupon_share_url?: string;
  click_url?: string;
  item_url?: string;
  url?: string;
  pict_url?: string;
  white_image?: string;
  volume?: number;
}

interface TaobaoErrorResponse {
  code?: number;
  msg?: string;
  sub_code?: string;
  sub_msg?: string;
}

interface TaobaoApiResponse {
  error_response?: TaobaoErrorResponse;
  tbk_dg_material_optional_response?: {
    result_list?: {
      map_data?: TaobaoMaterialItem[];
    };
  };
  tbk_item_info_get_response?: {
    results?: {
      n_tbk_item?: TaobaoMaterialItem[];
    };
  };
}

/**
 * 格式化 TOP 协议要求的北京时间时间戳：YYYY-MM-DD HH:mm:ss
 */
export function formatTaobaoTimestamp(date: Date = new Date()): string {
  const cstMs = date.getTime() + 8 * 60 * 60 * 1000;
  const cst = new Date(cstMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${cst.getUTCFullYear()}-${pad(cst.getUTCMonth() + 1)}-${pad(cst.getUTCDate())} ${pad(cst.getUTCHours())}:${pad(cst.getUTCMinutes())}:${pad(cst.getUTCSeconds())}`;
}

/**
 * 计算淘宝开放平台（TOP）MD5 签名
 * 算法：secret + 按键名 ASCII 升序拼接的 key+value + secret，取 MD5 大写十六进制
 */
export function signTaobaoParams(params: Record<string, string>, appSecret: string): string {
  const sortedKeys = Object.keys(params)
    .filter((key) => key !== 'sign' && params[key] !== undefined && params[key] !== '')
    .sort();
  let raw = appSecret;
  for (const key of sortedKeys) {
    raw += `${key}${params[key]}`;
  }
  raw += appSecret;
  return createHash('md5').update(raw, 'utf8').digest('hex').toUpperCase();
}

/**
 * 将淘宝/淘宝客 API 返回的商品节点归一化为标准报价
 */
export function mapTaobaoItemToOffer(item: TaobaoMaterialItem): NormalizedOffer | null {
  const rawId = item.item_id ?? item.num_iid;
  if (rawId === undefined || rawId === null || String(rawId).trim() === '') {
    return null;
  }

  const basePriceYuan = Number(item.zk_final_price ?? item.reserve_price ?? '');
  if (!Number.isFinite(basePriceYuan) || basePriceYuan <= 0) {
    return null;
  }

  const couponYuan = Number(item.coupon_amount ?? 0);
  const finalPriceYuan =
    Number.isFinite(couponYuan) && couponYuan > 0
      ? Math.max(0.01, basePriceYuan - couponYuan)
      : basePriceYuan;

  const rawUrl = item.coupon_share_url ?? item.click_url ?? item.item_url ?? item.url ?? '';
  const jumpPayload = rawUrl.startsWith('//') ? `https:${rawUrl}` : rawUrl;
  const shopName = item.shop_title ?? item.nick;
  const imageUrl = normalizeHttpImageUrl(item.pict_url) ?? normalizeHttpImageUrl(item.white_image);

  return {
    platform: PlatformCode.TAOBAO,
    externalItemId: String(rawId),
    title: item.title?.trim() || `淘宝商品 ${String(rawId)}`,
    ...(shopName ? { shopName: shopName.trim() } : {}),
    condition: ItemCondition.NEW,
    currency: CurrencyCode.CNY,
    originalPriceAmount: yuanToCents(finalPriceYuan),
    inStock: true,
    jumpType: jumpPayload ? JumpType.H5_LINK : JumpType.COPY_CODE,
    jumpPayload: jumpPayload || String(rawId),
    ...(imageUrl ? { imageUrl } : {}),
  };
}

/**
 * 淘宝适配器（对接淘宝联盟 TOP API：taobao.tbk.dg.material.optional / taobao.tbk.item.info.get）
 * 配置 TAOBAO_APP_KEY 与 TAOBAO_APP_SECRET 后启用真实调用
 */
@Injectable()
export class TaobaoAdapter implements PlatformAdapter {
  readonly platform = PlatformCode.TAOBAO;
  private readonly logger = new Logger(TaobaoAdapter.name);

  constructor(private readonly configService: ConfigService) {}

  get isConfigured(): boolean {
    const key = this.configService.get<string>('TAOBAO_APP_KEY');
    const secret = this.configService.get<string>('TAOBAO_APP_SECRET');
    return Boolean(key && secret);
  }

  async searchByKeyword(keyword: string, limit = 10): Promise<NormalizedOffer[]> {
    const normalizedKeyword = keyword.trim();
    if (!normalizedKeyword) {
      return [];
    }
    if (!this.isConfigured) {
      this.logger.debug(`TaobaoAdapter 未配置凭据，跳过关键词检索: ${normalizedKeyword}`);
      return [];
    }

    const adzoneId = this.configService.get<string>('TAOBAO_ADZONE_ID')?.trim();
    const businessParams: Record<string, string> = {
      q: normalizedKeyword,
      page_size: String(Math.min(Math.max(limit, 1), 100)),
      page_no: '1',
      ...(adzoneId ? { adzone_id: adzoneId } : {}),
    };

    const data = await this.request('taobao.tbk.dg.material.optional', businessParams);
    const items = data?.tbk_dg_material_optional_response?.result_list?.map_data ?? [];
    return items
      .map(mapTaobaoItemToOffer)
      .filter((offer): offer is NormalizedOffer => offer !== null)
      .slice(0, limit);
  }

  async fetchByExternalId(externalItemId: string): Promise<NormalizedOffer | null> {
    const normalizedId = externalItemId.trim();
    if (!normalizedId) {
      return null;
    }
    if (!this.isConfigured) {
      this.logger.debug(`TaobaoAdapter 未配置凭据，跳过商品查询: ${normalizedId}`);
      return null;
    }

    const data = await this.request('taobao.tbk.item.info.get', {
      num_iids: normalizedId,
      platform: '2',
    });
    const items = data?.tbk_item_info_get_response?.results?.n_tbk_item ?? [];
    const first = items[0];
    return first ? mapTaobaoItemToOffer(first) : null;
  }

  private async request(
    method: string,
    businessParams: Record<string, string>,
  ): Promise<TaobaoApiResponse | null> {
    const appKey = this.configService.get<string>('TAOBAO_APP_KEY') ?? '';
    const appSecret = this.configService.get<string>('TAOBAO_APP_SECRET') ?? '';
    const apiUrl =
      this.configService.get<string>('TAOBAO_API_URL')?.trim() || DEFAULT_TAOBAO_API_URL;
    const timeoutMs = Number(
      this.configService.get<string | number>('TAOBAO_TIMEOUT_MS', DEFAULT_TIMEOUT_MS),
    );

    const params: Record<string, string> = {
      method,
      app_key: appKey,
      timestamp: formatTaobaoTimestamp(),
      format: 'json',
      v: '2.0',
      sign_method: 'md5',
      ...businessParams,
    };
    params.sign = signTaobaoParams(params, appSecret);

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
        this.logger.warn(`Taobao API HTTP ${response.status} (${method})`);
        return null;
      }

      const payload = (await response.json()) as TaobaoApiResponse;
      if (payload.error_response) {
        const err = payload.error_response;
        this.logger.warn(
          `Taobao API 错误 (${method}): [${err.code ?? ''}/${err.sub_code ?? ''}] ${err.sub_msg ?? err.msg ?? '未知错误'}`,
        );
        return null;
      }
      return payload;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Taobao API 请求失败 (${method}): ${message}`);
      return null;
    }
  }
}
