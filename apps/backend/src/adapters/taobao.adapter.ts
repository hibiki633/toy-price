import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CurrencyCode, ItemCondition, JumpType, PlatformCode } from '@toy-price/api-types';
import { yuanToCents } from '@toy-price/shared';
import { normalizeHttpImageUrl } from './image-url.util';
import type {
  NormalizedOffer,
  OfferPromotionJump,
  PlatformAdapter,
} from './platform-adapter.interface';

const DEFAULT_TAOBAO_API_URL = 'https://eco.taobao.com/router/rest';
const DEFAULT_TIMEOUT_MS = 8000;
const TAOBAO_PROMOTION_HOSTS = new Set([
  's.click.taobao.com',
  's.click.tmall.com',
  'uland.taobao.com',
  'mos.m.taobao.com',
  'temai.m.taobao.com',
  'ai.m.taobao.com',
  'equity.taobao.com',
  'click.mz.simba.taobao.com',
  'market.m.taobao.com',
]);

interface TaobaoMaterialItem {
  item_id?: string | number;
  num_iid?: string | number;
  title?: string;
  shop_title?: string;
  nick?: string;
  sale_price?: string | number;
  zk_final_price?: string | number;
  reserve_price?: string | number;
  coupon_amount?: string | number;
  coupon_start_fee?: string | number;
  presale_deposit?: string | number;
  presale_discount_fee_text?: string;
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
  tbk_tpwd_create_response?: {
    data?: {
      model?: string;
      password_simple?: string;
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
 * 规范化淘宝推广/商品跳转 URL：
 * - 去首尾空白，以 // 开头时补全 https:
 * - 仅允许合法且不含空白字符的 http(s):// URL（不限 500 字符，兼容长联盟推广链）
 */
export function normalizeTaobaoJumpUrl(raw?: string): string | undefined {
  if (typeof raw !== 'string') {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }
  const candidate = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
  if (!/^https?:\/\/\S+$/i.test(candidate)) {
    return undefined;
  }
  try {
    const parsed = new URL(candidate);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
      return undefined;
    }
    return candidate;
  } catch {
    return undefined;
  }
}

/**
 * 提取并校验合法的淘宝联盟官方推广链接（用于 taobao.tbk.tpwd.create）：
 * - 仅放行 s.click.taobao.com / uland.taobao.com 等官方联盟推广域名
 * - 拒绝普通商品详情页（item.taobao.com / detail.tmall.com 等）及含内嵌凭据或非官方域名的链接
 */
export function extractTaobaoPromotionUrl(raw?: string | null): string | undefined {
  if (typeof raw !== 'string') {
    return undefined;
  }
  const normalized = normalizeTaobaoJumpUrl(raw);
  if (!normalized) {
    return undefined;
  }
  try {
    const parsed = new URL(normalized);
    if (parsed.username || parsed.password) {
      return undefined;
    }
    if (!TAOBAO_PROMOTION_HOSTS.has(parsed.hostname.toLowerCase())) {
      return undefined;
    }
    return normalized;
  } catch {
    return undefined;
  }
}

/** 判断 URL 是否为可用于生成淘口令的合法淘宝联盟官方推广链接 */
export function isTaobaoPromotionUrl(raw?: string | null): boolean {
  return extractTaobaoPromotionUrl(raw) !== undefined;
}

/**
 * 将淘宝/淘宝客 API 返回的商品节点归一化为标准报价
 */
export function mapTaobaoItemToOffer(item: TaobaoMaterialItem): NormalizedOffer | null {
  const rawId = item.item_id ?? item.num_iid;
  const externalItemId = rawId === undefined || rawId === null ? '' : String(rawId).trim();
  if (!externalItemId) {
    return null;
  }

  // 过滤预售定金商品，避免定金价格污染比价；presale_deposit > 0 或存在预售立减文案时统一拦截
  if (item.presale_deposit !== undefined && item.presale_deposit !== null) {
    const rawDeposit = String(item.presale_deposit).trim();
    if (rawDeposit !== '') {
      const deposit = Number(rawDeposit);
      if (Number.isFinite(deposit) && deposit > 0) {
        return null;
      }
    }
  }
  if (
    typeof item.presale_discount_fee_text === 'string' &&
    item.presale_discount_fee_text.trim() !== ''
  ) {
    return null;
  }

  // 价格优先取活动价 sale_price，缺失或非法时依次回退 zk_final_price / reserve_price
  let basePriceCents = 0;
  for (const candidate of [item.sale_price, item.zk_final_price, item.reserve_price]) {
    if (candidate === undefined || candidate === null) {
      continue;
    }
    const rawPrice = String(candidate).trim();
    if (!rawPrice) {
      continue;
    }
    const priceYuan = Number(rawPrice);
    if (!Number.isFinite(priceYuan) || priceYuan <= 0) {
      continue;
    }
    const cents = yuanToCents(priceYuan);
    if (cents > 0) {
      basePriceCents = cents;
      break;
    }
  }
  if (basePriceCents <= 0) {
    return null;
  }

  let couponCents = 0;
  if (item.coupon_amount !== undefined && item.coupon_amount !== null) {
    const rawCoupon = String(item.coupon_amount).trim();
    if (rawCoupon !== '') {
      const couponYuan = Number(rawCoupon);
      if (Number.isFinite(couponYuan) && couponYuan > 0) {
        couponCents = yuanToCents(couponYuan);
      }
    }
  }

  let canApplyCoupon = couponCents > 0;
  if (canApplyCoupon && item.coupon_start_fee !== undefined && item.coupon_start_fee !== null) {
    const rawStartFee = String(item.coupon_start_fee).trim();
    if (rawStartFee !== '') {
      const startFeeYuan = Number(rawStartFee);
      if (!Number.isFinite(startFeeYuan) || startFeeYuan < 0) {
        // 满减门槛非空但为非法/负数脏值时保守不扣减，避免低估到手价
        canApplyCoupon = false;
      } else if (startFeeYuan > 0) {
        const startFeeCents = yuanToCents(startFeeYuan);
        if (basePriceCents < startFeeCents) {
          canApplyCoupon = false;
        }
      }
    }
  }

  const finalPriceCents = canApplyCoupon
    ? Math.max(1, basePriceCents - couponCents)
    : basePriceCents;

  const normalizedUrl = [item.coupon_share_url, item.click_url, item.item_url, item.url]
    .map(normalizeTaobaoJumpUrl)
    .find((url): url is string => url !== undefined);
  // 无有效推广 URL 时不再将裸 ID 伪装为 COPY_CODE，仅纯数字 ID 回退标准商品详情页 H5 链接
  const fallbackDetailUrl = /^\d+$/.test(externalItemId)
    ? `https://item.taobao.com/item.htm?id=${externalItemId}`
    : '';
  const jumpPayload = normalizedUrl ?? fallbackDetailUrl;

  const shopName = item.shop_title?.trim() || item.nick?.trim() || undefined;
  const imageUrl = normalizeHttpImageUrl(item.pict_url) ?? normalizeHttpImageUrl(item.white_image);

  return {
    platform: PlatformCode.TAOBAO,
    externalItemId,
    title: item.title?.trim() || `淘宝商品 ${externalItemId}`,
    ...(shopName ? { shopName } : {}),
    condition: ItemCondition.NEW,
    currency: CurrencyCode.CNY,
    originalPriceAmount: finalPriceCents,
    inStock: true,
    jumpType: JumpType.H5_LINK,
    jumpPayload,
    ...(imageUrl ? { imageUrl } : {}),
  };
}

/**
 * 淘宝适配器（对接淘宝联盟 TOP API：taobao.tbk.dg.material.optional / taobao.tbk.item.info.get）
 * 需配置 TAOBAO_APP_KEY、TAOBAO_APP_SECRET 与 TAOBAO_ADZONE_ID，且未设置 TAOBAO_ENABLED=false
 */
@Injectable()
export class TaobaoAdapter implements PlatformAdapter {
  readonly platform = PlatformCode.TAOBAO;
  private readonly logger = new Logger(TaobaoAdapter.name);

  constructor(private readonly configService: ConfigService) {}

  get isConfigured(): boolean {
    const enabledRaw = this.configService.get<string | boolean>('TAOBAO_ENABLED');
    if (
      enabledRaw === false ||
      (typeof enabledRaw === 'string' && enabledRaw.trim().toLowerCase() === 'false')
    ) {
      return false;
    }
    const key = this.configService.get<string>('TAOBAO_APP_KEY')?.trim();
    const secret = this.configService.get<string>('TAOBAO_APP_SECRET')?.trim();
    const adzoneId = this.configService.get<string>('TAOBAO_ADZONE_ID')?.trim();
    return Boolean(key && secret && adzoneId);
  }

  async searchByKeyword(keyword: string, limit = 10): Promise<NormalizedOffer[]> {
    const normalizedKeyword = typeof keyword === 'string' ? keyword.trim() : '';
    if (!normalizedKeyword) {
      return [];
    }
    if (!Number.isFinite(limit) || limit <= 0) {
      return [];
    }
    const safeLimit = Math.floor(limit);
    if (safeLimit <= 0) {
      return [];
    }
    if (!this.isConfigured) {
      this.logger.debug(`TaobaoAdapter 未配置凭据或已停用，跳过关键词检索: ${normalizedKeyword}`);
      return [];
    }

    const adzoneId = this.configService.get<string>('TAOBAO_ADZONE_ID')?.trim() ?? '';
    const businessParams: Record<string, string> = {
      q: normalizedKeyword,
      page_size: String(Math.min(Math.max(safeLimit, 1), 100)),
      page_no: '1',
      adzone_id: adzoneId,
    };

    const data = await this.request('taobao.tbk.dg.material.optional', businessParams);
    const items = data?.tbk_dg_material_optional_response?.result_list?.map_data ?? [];
    return items
      .map(mapTaobaoItemToOffer)
      .filter((offer): offer is NormalizedOffer => offer !== null)
      .slice(0, safeLimit);
  }

  async fetchByExternalId(
    externalItemId: string,
    options?: { bizSceneId?: string | number },
  ): Promise<NormalizedOffer | null> {
    const normalizedId = typeof externalItemId === 'string' ? externalItemId.trim() : '';
    if (!normalizedId) {
      return null;
    }
    if (!this.isConfigured) {
      this.logger.debug(`TaobaoAdapter 未配置凭据或已停用，跳过商品查询: ${normalizedId}`);
      return null;
    }

    const rawBizSceneId =
      options?.bizSceneId ??
      this.configService.get<string | number>('TAOBAO_ITEM_INFO_BIZ_SCENE_ID');
    const bizSceneId =
      rawBizSceneId !== undefined && rawBizSceneId !== null ? String(rawBizSceneId).trim() : '';
    const businessParams: Record<string, string> = {
      num_iids: normalizedId,
      platform: '2',
      ...(bizSceneId && /^[1-9]\d*$/.test(bizSceneId) ? { biz_scene_id: bizSceneId } : {}),
    };

    const data = await this.request('taobao.tbk.item.info.get', businessParams);
    const items = data?.tbk_item_info_get_response?.results?.n_tbk_item ?? [];
    const first = items[0];
    return first ? mapTaobaoItemToOffer(first) : null;
  }

  /**
   * 按需调用 11655（taobao.tbk.tpwd.create）为合法淘宝联盟推广链接生成淘口令
   * - 免授权且仅传必填参数 url（不传 session/text/logo/ext/user_id）
   * - 优先返回 data.model（兼容 iOS 14+），为空时兜底 data.password_simple，严禁篡改返回文案或短链
   */
  async generatePromotionJump(url: string): Promise<OfferPromotionJump | null> {
    if (!this.isConfigured) {
      this.logger.debug('TaobaoAdapter 未配置凭据或已停用，跳过淘口令生成');
      return null;
    }

    const promoUrl = extractTaobaoPromotionUrl(url);
    if (!promoUrl) {
      return null;
    }

    const data = await this.request('taobao.tbk.tpwd.create', {
      url: promoUrl,
    });
    const tpwdData = data?.tbk_tpwd_create_response?.data;
    if (!tpwdData) {
      return null;
    }

    const model =
      typeof tpwdData.model === 'string' && tpwdData.model.trim() !== ''
        ? tpwdData.model
        : undefined;
    const passwordSimple =
      typeof tpwdData.password_simple === 'string' && tpwdData.password_simple.trim() !== ''
        ? tpwdData.password_simple
        : undefined;
    const copyCode = model ?? passwordSimple;
    if (!copyCode) {
      return null;
    }

    return {
      copyCode,
      fallbackUrl: promoUrl,
    };
  }

  private async request(
    method: string,
    businessParams: Record<string, string>,
  ): Promise<TaobaoApiResponse | null> {
    const appKey = this.configService.get<string>('TAOBAO_APP_KEY')?.trim() ?? '';
    const appSecret = this.configService.get<string>('TAOBAO_APP_SECRET')?.trim() ?? '';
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
