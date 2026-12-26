import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CurrencyCode, ItemCondition, JumpType, PlatformCode } from '@toy-price/api-types';
import { yuanToCents } from '@toy-price/shared';
import { sanitizeErrorSummary } from '../common/error-sanitize.util';
import { normalizeHttpImageUrl } from './image-url.util';
import type {
  AdapterFetchResult,
  AdapterSearchOptions,
  AdapterSearchResult,
  NormalizedOffer,
  OfferPromotionJump,
  PlatformAdapter,
} from './platform-adapter.interface';

const DEFAULT_TAOBAO_API_URL = 'https://eco.taobao.com/router/rest';
const DEFAULT_TIMEOUT_MS = 8000;
/**
 * 淘宝联盟 .upgrade（27939）加密 item_id 格式：`<动态前缀>-<稳定后缀>`
 * - 实测动态前缀为 25~26 位字母数字（每次检索轮换），放宽至 20~40 位兼容上下浮动
 * - 实测稳定后缀为 19~20 位字母数字（跨检索稳定不变），放宽至 16~40 位
 * - 严格排除纯数字 num_iid、短测试 ID（如 tb-1001）、UUID（多连字符）等非匹配格式
 */
const TAOBAO_UPGRADE_DYNAMIC_ID_REGEX =
  /^[A-Za-z0-9][A-Za-z0-9_]{19,39}-([A-Za-z0-9][A-Za-z0-9_]{15,39})$/;
const TAOBAO_PROMOTION_HOSTS = new Set([
  's.click.taobao.com',
  'uland.taobao.com',
  'temai.m.taobao.com',
  'ai.m.taobao.com',
]);

interface TaobaoItemBasicInfo {
  title?: string;
  short_title?: string;
  pict_url?: string;
  white_image?: string;
  shop_title?: string;
  nick?: string;
  volume?: number;
}

interface TaobaoPricePromotionInfo {
  final_promotion_price?: string | number;
  sale_price?: string | number;
  zk_final_price?: string | number;
  reserve_price?: string | number;
  coupon_amount?: string | number;
  coupon_start_fee?: string | number;
  presale_deposit?: string | number;
  presale_discount_fee_text?: string;
  presale_tail_start_time?: string | number;
}

interface TaobaoPublishInfo {
  click_url?: string;
  coupon_share_url?: string;
  item_url?: string;
  url?: string;
}

interface TaobaoPresaleInfo {
  presale_deposit?: string | number;
  presale_discount_fee_text?: string;
  presale_tail_start_time?: string | number;
}

interface TaobaoMaterialItem {
  item_id?: string | number;
  num_iid?: string | number;
  title?: string;
  short_title?: string;
  shop_title?: string;
  nick?: string;
  final_promotion_price?: string | number;
  sale_price?: string | number;
  zk_final_price?: string | number;
  reserve_price?: string | number;
  coupon_amount?: string | number;
  coupon_start_fee?: string | number;
  presale_deposit?: string | number;
  presale_discount_fee_text?: string;
  presale_tail_start_time?: string | number;
  coupon_share_url?: string;
  click_url?: string;
  item_url?: string;
  url?: string;
  pict_url?: string;
  white_image?: string;
  volume?: number;
  /** taobao.tbk.dg.material.optional.upgrade 嵌套商品基础信息 */
  item_basic_info?: TaobaoItemBasicInfo;
  /** taobao.tbk.dg.material.optional.upgrade 嵌套价格促销信息 */
  price_promotion_info?: TaobaoPricePromotionInfo;
  /** taobao.tbk.dg.material.optional.upgrade 嵌套推广链接信息 */
  publish_info?: TaobaoPublishInfo;
  /** taobao.tbk.dg.material.optional.upgrade 嵌套预售信息 */
  presale_info?: TaobaoPresaleInfo;
}

interface TaobaoErrorResponse {
  code?: number;
  msg?: string;
  sub_code?: string;
  sub_msg?: string;
}

interface TaobaoApiResponse {
  error_response?: TaobaoErrorResponse;
  tbk_dg_material_optional_upgrade_response?: {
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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeScalarId(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return '';
}

function normalizeOptionalText(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed || undefined;
}

function parsePositivePriceCents(raw: unknown): number | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    return null;
  }
  const normalized = typeof raw === 'string' ? raw.trim() : String(raw);
  if (!normalized) {
    return null;
  }
  const priceYuan = Number(normalized);
  if (!Number.isFinite(priceYuan) || priceYuan <= 0) {
    return null;
  }
  const cents = yuanToCents(priceYuan);
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

function hasPositivePresaleDeposit(raw: unknown): boolean {
  if (raw === undefined || raw === null) {
    return false;
  }
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    return false;
  }
  const normalized = typeof raw === 'string' ? raw.trim() : String(raw);
  if (!normalized) {
    return false;
  }
  const deposit = Number(normalized);
  return Number.isFinite(deposit) && deposit > 0;
}

function hasActivePresaleTailStartTime(raw: unknown): boolean {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) {
      return false;
    }
    const numeric = Number(trimmed);
    if (Number.isFinite(numeric)) {
      return numeric > 0;
    }
    return !Number.isNaN(Date.parse(trimmed));
  }
  return false;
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
 * - 仅放行 s.click.taobao.com / uland.taobao.com / temai.m.taobao.com / ai.m.taobao.com 核心官方推广域名
 * - 对 uland.taobao.com 显式排除不兼容淘口令生成的 /item/edetail（含尾斜杠/大小写变体），保留 /coupon/edetail 等合法推广路径
 * - 将 http:// 与大写协议前缀统一归一化为小写 https://，且不经 URL.toString() 重写原始查询参数编码
 * - 拒绝普通商品详情页、含内嵌凭据链接、非官方域名及无查询参数的空根路径链接（如 https://s.click.taobao.com/）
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
    const hostname = parsed.hostname.toLowerCase();
    if (!TAOBAO_PROMOTION_HOSTS.has(hostname)) {
      return undefined;
    }
    if ((parsed.pathname === '' || /^\/+$/.test(parsed.pathname)) && !parsed.search) {
      return undefined;
    }
    if (hostname === 'uland.taobao.com') {
      const normalizedPath = parsed.pathname.toLowerCase().replace(/\/+$/, '');
      if (normalizedPath === '/item/edetail') {
        return undefined;
      }
    }
    return normalized.replace(/^https?:\/\//i, 'https://');
  } catch {
    return undefined;
  }
}

function buildRedactedTaobaoUrlMeta(rawUrl: string): {
  protocol: string;
  host: string;
  pathname: string;
  urlLength: number;
} {
  try {
    const parsed = new URL(rawUrl);
    return {
      protocol: parsed.protocol,
      host: parsed.host,
      pathname: parsed.pathname,
      urlLength: rawUrl.length,
    };
  } catch {
    return {
      protocol: 'invalid',
      host: 'invalid',
      pathname: '',
      urlLength: rawUrl.length,
    };
  }
}

/** 判断 URL 是否为可用于生成淘口令的合法淘宝联盟官方推广链接 */
export function isTaobaoPromotionUrl(raw?: string | null): boolean {
  return extractTaobaoPromotionUrl(raw) !== undefined;
}

/**
 * 判断淘宝 externalItemId 是否属于 .upgrade（27939）动态前缀格式 `<动态前缀>-<稳定后缀>`
 */
export function isTaobaoDynamicItemId(externalItemId: string): boolean {
  if (typeof externalItemId !== 'string') {
    return false;
  }
  return TAOBAO_UPGRADE_DYNAMIC_ID_REGEX.test(externalItemId.trim());
}

/**
 * 提取淘宝商品的稳定去重 ID：
 * - 若匹配 .upgrade 加密格式 `<动态前缀>-<稳定后缀>`，提取稳定后缀（跨检索不变）
 * - 纯数字 num_iid、短测试 ID（如 tb-1001）或其他非匹配格式原样返回（去除首尾空白）
 * 注意：仅用于去重键与缓存键；调用 item.info.get 等上游接口时仍需使用完整的 externalItemId。
 */
export function extractTaobaoStableItemId(externalItemId: string): string {
  if (typeof externalItemId !== 'string') {
    return '';
  }
  const trimmed = externalItemId.trim();
  if (!trimmed) {
    return '';
  }
  const match = TAOBAO_UPGRADE_DYNAMIC_ID_REGEX.exec(trimmed);
  if (match) {
    return match[1];
  }
  return trimmed;
}

/**
 * 将淘宝/淘宝客 API 返回的商品节点归一化为标准报价
 * 兼容 27939（taobao.tbk.dg.material.optional.upgrade 嵌套结构）与 16189（taobao.tbk.item.info.get 扁平结构）
 */
export function mapTaobaoItemToOffer(item: TaobaoMaterialItem): NormalizedOffer | null {
  if (typeof item !== 'object' || item === null || Array.isArray(item)) {
    return null;
  }

  const basicInfo = isPlainRecord(item.item_basic_info)
    ? (item.item_basic_info as TaobaoItemBasicInfo)
    : undefined;
  const priceInfo = isPlainRecord(item.price_promotion_info)
    ? (item.price_promotion_info as TaobaoPricePromotionInfo)
    : undefined;
  const publishInfo = isPlainRecord(item.publish_info)
    ? (item.publish_info as TaobaoPublishInfo)
    : undefined;
  const presaleInfo = isPlainRecord(item.presale_info)
    ? (item.presale_info as TaobaoPresaleInfo)
    : undefined;

  const externalItemId = normalizeScalarId(item.item_id) || normalizeScalarId(item.num_iid);
  if (!externalItemId) {
    return null;
  }

  // 过滤预售定金商品，避免定金价格污染比价；presale_deposit > 0、存在预售立减文案或尾款开始时间时统一拦截
  const presaleDepositCandidates = [
    presaleInfo?.presale_deposit,
    priceInfo?.presale_deposit,
    item.presale_deposit,
  ];
  if (presaleDepositCandidates.some(hasPositivePresaleDeposit)) {
    return null;
  }

  const presaleDiscountTextCandidates = [
    presaleInfo?.presale_discount_fee_text,
    priceInfo?.presale_discount_fee_text,
    item.presale_discount_fee_text,
  ];
  if (presaleDiscountTextCandidates.some((text) => normalizeOptionalText(text) !== undefined)) {
    return null;
  }

  const presaleTailStartTimeCandidates = [
    presaleInfo?.presale_tail_start_time,
    priceInfo?.presale_tail_start_time,
    item.presale_tail_start_time,
  ];
  if (presaleTailStartTimeCandidates.some(hasActivePresaleTailStartTime)) {
    return null;
  }

  // 1. 优先取 .upgrade 预估到手价 final_promotion_price（已扣减券/满减，不重复扣券）
  const directFinalPriceCents =
    parsePositivePriceCents(priceInfo?.final_promotion_price) ??
    parsePositivePriceCents(item.final_promotion_price);

  let finalPriceCents = directFinalPriceCents ?? 0;
  if (finalPriceCents <= 0) {
    // 2. 回退 16189 / 基础价优先级：sale_price > zk_final_price > reserve_price
    let basePriceCents = 0;
    for (const candidate of [
      priceInfo?.sale_price,
      item.sale_price,
      priceInfo?.zk_final_price,
      item.zk_final_price,
      priceInfo?.reserve_price,
      item.reserve_price,
    ]) {
      const cents = parsePositivePriceCents(candidate);
      if (cents !== null) {
        basePriceCents = cents;
        break;
      }
    }
    if (basePriceCents <= 0) {
      return null;
    }

    const rawCouponSource = priceInfo?.coupon_amount ?? item.coupon_amount;
    let couponCents = 0;
    if (typeof rawCouponSource === 'string' || typeof rawCouponSource === 'number') {
      const rawCoupon = String(rawCouponSource).trim();
      if (rawCoupon !== '') {
        const couponYuan = Number(rawCoupon);
        if (Number.isFinite(couponYuan) && couponYuan > 0) {
          couponCents = yuanToCents(couponYuan);
        }
      }
    }

    let canApplyCoupon = couponCents > 0;
    const rawStartFeeSource = priceInfo?.coupon_start_fee ?? item.coupon_start_fee;
    if (
      canApplyCoupon &&
      (typeof rawStartFeeSource === 'string' || typeof rawStartFeeSource === 'number')
    ) {
      const rawStartFee = String(rawStartFeeSource).trim();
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

    finalPriceCents = canApplyCoupon ? Math.max(1, basePriceCents - couponCents) : basePriceCents;
  }

  // 优先选取通过 extractTaobaoPromotionUrl 校验的官方推广链接，避免非白名单链接遮蔽有效 uland/s.click 推广链
  const urlCandidates = [
    publishInfo?.click_url,
    publishInfo?.coupon_share_url,
    publishInfo?.item_url,
    publishInfo?.url,
    item.coupon_share_url,
    item.click_url,
    item.item_url,
    item.url,
  ];
  const promotionUrl = urlCandidates
    .map((candidate) =>
      typeof candidate === 'string' ? extractTaobaoPromotionUrl(candidate) : undefined,
    )
    .find((url): url is string => url !== undefined);
  const normalizedUrl =
    promotionUrl ??
    urlCandidates
      .map((candidate) =>
        typeof candidate === 'string' ? normalizeTaobaoJumpUrl(candidate) : undefined,
      )
      .find((url): url is string => url !== undefined);
  // 无有效推广 URL 时不再将裸 ID 伪装为 COPY_CODE，仅纯数字 ID 回退标准商品详情页 H5 链接
  const fallbackDetailUrl = /^\d+$/.test(externalItemId)
    ? `https://item.taobao.com/item.htm?id=${externalItemId}`
    : '';
  const jumpPayload = normalizedUrl ?? fallbackDetailUrl;

  const title =
    normalizeOptionalText(basicInfo?.title) ??
    normalizeOptionalText(basicInfo?.short_title) ??
    normalizeOptionalText(item.title) ??
    normalizeOptionalText(item.short_title) ??
    `淘宝商品 ${externalItemId}`;
  const shopName =
    normalizeOptionalText(basicInfo?.shop_title) ??
    normalizeOptionalText(basicInfo?.nick) ??
    normalizeOptionalText(item.shop_title) ??
    normalizeOptionalText(item.nick);
  const imageUrl =
    normalizeHttpImageUrl(normalizeOptionalText(basicInfo?.pict_url)) ??
    normalizeHttpImageUrl(normalizeOptionalText(basicInfo?.white_image)) ??
    normalizeHttpImageUrl(normalizeOptionalText(item.pict_url)) ??
    normalizeHttpImageUrl(normalizeOptionalText(item.white_image));

  return {
    platform: PlatformCode.TAOBAO,
    externalItemId,
    title,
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
 * 淘宝适配器（对接淘宝联盟 TOP API：taobao.tbk.dg.material.optional.upgrade / taobao.tbk.item.info.get / taobao.tbk.tpwd.create）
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

  async searchByKeyword(
    keyword: string,
    limit = 10,
    options?: AdapterSearchOptions,
  ): Promise<NormalizedOffer[]> {
    const result = await this.searchByKeywordWithMeta(keyword, limit, options);
    return result.offers;
  }

  async searchByKeywordWithMeta(
    keyword: string,
    limit = 10,
    options?: AdapterSearchOptions,
  ): Promise<AdapterSearchResult> {
    const startedAtMs = Date.now();
    const normalizedKeyword = typeof keyword === 'string' ? keyword.trim() : '';
    if (!normalizedKeyword) {
      return {
        offers: [],
        stat: {
          platform: this.platform,
          status: 'skipped',
          rawCount: 0,
          durationMs: 0,
          retryCount: 0,
          errorCode: 'EMPTY_KEYWORD',
        },
      };
    }
    if (!Number.isFinite(limit) || limit <= 0) {
      return {
        offers: [],
        stat: {
          platform: this.platform,
          status: 'skipped',
          rawCount: 0,
          durationMs: 0,
          retryCount: 0,
          errorCode: 'LIMIT_ZERO',
        },
      };
    }
    const safeLimit = Math.floor(limit);
    if (safeLimit <= 0) {
      return {
        offers: [],
        stat: {
          platform: this.platform,
          status: 'skipped',
          rawCount: 0,
          durationMs: 0,
          retryCount: 0,
          errorCode: 'LIMIT_ZERO',
        },
      };
    }
    if (!this.isConfigured) {
      this.logger.debug(`TaobaoAdapter 未配置凭据或已停用，跳过关键词检索: ${normalizedKeyword}`);
      return {
        offers: [],
        stat: {
          platform: this.platform,
          status: 'skipped',
          rawCount: 0,
          durationMs: 0,
          retryCount: 0,
          errorCode: 'NOT_CONFIGURED',
        },
      };
    }

    const page =
      options?.page !== undefined && Number.isFinite(options.page) && Math.trunc(options.page) >= 1
        ? Math.trunc(options.page)
        : 1;
    const adzoneId = this.configService.get<string>('TAOBAO_ADZONE_ID')?.trim() ?? '';
    const businessParams: Record<string, string> = {
      q: normalizedKeyword,
      page_size: String(Math.min(Math.max(safeLimit, 1), 100)),
      page_no: String(page),
      adzone_id: adzoneId,
      platform: '2',
    };

    const outcome = await this.requestWithOutcome(
      'taobao.tbk.dg.material.optional.upgrade',
      businessParams,
    );
    const durationMs = Math.max(0, Date.now() - startedAtMs);
    if (!outcome.ok) {
      return {
        offers: [],
        stat: {
          platform: this.platform,
          status: 'error',
          rawCount: 0,
          durationMs,
          retryCount: 0,
          errorCode: outcome.errorCode,
          errorMessage: outcome.errorMessage,
        },
      };
    }

    if (outcome.emptyResult) {
      return {
        offers: [],
        stat: {
          platform: this.platform,
          status: 'ok',
          rawCount: 0,
          upstreamRawCount: 0,
          hasMore: false,
          durationMs,
          retryCount: 0,
        },
      };
    }

    const rawItems = outcome.data?.tbk_dg_material_optional_upgrade_response?.result_list?.map_data;
    const items = Array.isArray(rawItems) ? rawItems : [];
    const upstreamRawCount = items.length;
    const offers = items
      .map(mapTaobaoItemToOffer)
      .filter((offer): offer is NormalizedOffer => offer !== null)
      .slice(0, safeLimit);

    if (upstreamRawCount > 0 && offers.length === 0) {
      const safeKeyword = sanitizeErrorSummary(normalizedKeyword);
      this.logger.log(
        `Taobao 检索结果已全部被映射过滤 reason=FILTERED_ALL_PRESALE_OR_PRICE keyword=${JSON.stringify(safeKeyword)} upstreamCount=${upstreamRawCount} mappedCount=0`,
      );
    }

    return {
      offers,
      stat: {
        platform: this.platform,
        status: 'ok',
        rawCount: offers.length,
        upstreamRawCount,
        ...(upstreamRawCount === 0 ? { hasMore: false } : {}),
        durationMs,
        retryCount: 0,
      },
    };
  }

  async fetchByExternalId(
    externalItemId: string,
    options?: { bizSceneId?: string | number },
  ): Promise<NormalizedOffer | null> {
    const result = await this.fetchByExternalIdWithMeta(externalItemId, options);
    return result.offer;
  }

  async fetchByExternalIdWithMeta(
    externalItemId: string,
    options?: { bizSceneId?: string | number },
  ): Promise<AdapterFetchResult> {
    const normalizedId = typeof externalItemId === 'string' ? externalItemId.trim() : '';
    if (!normalizedId) {
      return { status: 'skipped', offer: null, errorCode: 'EMPTY_ID' };
    }
    if (!this.isConfigured) {
      this.logger.debug(`TaobaoAdapter 未配置凭据或已停用，跳过商品查询: ${normalizedId}`);
      return { status: 'skipped', offer: null, errorCode: 'NOT_CONFIGURED' };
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

    const outcome = await this.requestWithOutcome('taobao.tbk.item.info.get', businessParams);
    if (!outcome.ok) {
      return {
        status: 'error',
        offer: null,
        errorCode: outcome.errorCode,
        errorMessage: outcome.errorMessage,
      };
    }

    const rawItems = outcome.data?.tbk_item_info_get_response?.results?.n_tbk_item;
    const first = Array.isArray(rawItems) ? rawItems[0] : undefined;
    const offer = first ? mapTaobaoItemToOffer(first) : null;
    if (!offer) {
      return { status: 'not_found', offer: null };
    }
    return { status: 'ok', offer };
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

    const outcome = await this.requestWithOutcome('taobao.tbk.tpwd.create', {
      url: promoUrl,
    });
    if (!outcome.ok) {
      const meta = buildRedactedTaobaoUrlMeta(promoUrl);
      this.logger.warn(
        `Taobao 淘口令生成失败 (code=${outcome.errorCode}, sub_code=${outcome.subCode ?? ''}, protocol=${meta.protocol}, host=${meta.host}, pathname=${meta.pathname}, urlLength=${meta.urlLength}): ${outcome.errorMessage}`,
      );
      return null;
    }

    const tpwdData = outcome.data?.tbk_tpwd_create_response?.data;
    if (!isPlainRecord(tpwdData)) {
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

  private async requestWithOutcome(
    method: string,
    businessParams: Record<string, string>,
  ): Promise<
    | { ok: true; data: TaobaoApiResponse; emptyResult?: true }
    | { ok: false; errorCode: string; errorMessage: string; subCode?: string }
  > {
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
        const errorCode = `HTTP_${response.status}`;
        const errorMessage = `HTTP ${response.status}`;
        this.logger.warn(`Taobao API HTTP ${response.status} (${method})`);
        return { ok: false, errorCode, errorMessage };
      }

      const rawPayload: unknown = await response.json();
      if (!isPlainRecord(rawPayload)) {
        this.logger.warn(`Taobao API 响应结构异常 (${method})`);
        return { ok: false, errorCode: 'INVALID_RESPONSE', errorMessage: '响应结构异常' };
      }
      const payload = rawPayload as TaobaoApiResponse;
      if (isPlainRecord(payload.error_response)) {
        const err = payload.error_response;
        const rawMessage = err.sub_msg ?? err.msg ?? '未知错误';
        const errorMessage = sanitizeErrorSummary(rawMessage);
        const subCode = String(err.sub_code ?? '').trim();
        if (
          method === 'taobao.tbk.dg.material.optional.upgrade' &&
          Number(err.code) === 15 &&
          subCode === '50001'
        ) {
          const safeKeyword = businessParams.q ? sanitizeErrorSummary(businessParams.q) : '';
          this.logger.debug(
            `Taobao API 无匹配结果 (${method}) reason=EMPTY_50001 keyword=${JSON.stringify(safeKeyword)}: [${err.code ?? ''}/${subCode}] ${errorMessage}`,
          );
          return { ok: true, data: {}, emptyResult: true };
        }
        const combined = `${err.code ?? ''} ${err.sub_code ?? ''} ${rawMessage}`;
        const errorCode = /rate[_\s-]?limit|qps|flow|限流|频次|频率|accesscontrol\.limited/i.test(
          combined,
        )
          ? 'RATE_LIMIT'
          : err.code !== undefined
            ? `TAOBAO_${err.code}`
            : 'TAOBAO_API_ERROR';
        this.logger.warn(
          `Taobao API 错误 (${method}): [${err.code ?? ''}/${subCode}] ${errorMessage}`,
        );
        return { ok: false, errorCode, errorMessage, ...(subCode ? { subCode } : {}) };
      }
      return { ok: true, data: payload };
    } catch (error) {
      const errorMessage = sanitizeErrorSummary(error);
      const isTimeout =
        (error instanceof Error &&
          (error.name === 'TimeoutError' || error.name === 'AbortError')) ||
        /timeout|timed\s*out/i.test(errorMessage);
      const errorCode = isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR';
      this.logger.warn(`Taobao API 请求失败 (${method}): ${errorMessage}`);
      return { ok: false, errorCode, errorMessage };
    }
  }
}
