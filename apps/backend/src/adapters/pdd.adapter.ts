import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CurrencyCode, ItemCondition, JumpType, PlatformCode } from '@toy-price/api-types';
import { sanitizeErrorSummary } from '../common/error-sanitize.util';
import { normalizeHttpImageUrl } from './image-url.util';
import type {
  AdapterSearchResult,
  NormalizedOffer,
  OfferPromotionJump,
  PlatformAdapter,
} from './platform-adapter.interface';

export { normalizeHttpImageUrl };

export const PDD_ADAPTER_RUNTIME_OPTIONS = Symbol('PDD_ADAPTER_RUNTIME_OPTIONS');

const DEFAULT_PDD_API_URL = 'https://gw-api.pinduoduo.com/api/router';
const DEFAULT_TIMEOUT_MS = 8000;
const DEFAULT_PDD_CUSTOM_PARAMETERS = '{"uid":"toy-price"}';
const DEFAULT_PDD_MIN_INTERVAL_MS = 500;
const DEFAULT_PDD_MAX_RETRIES = 2;
const MAX_ALLOWED_PDD_RETRIES = 5;
const DEFAULT_PDD_RETRY_BASE_DELAY_MS = 800;
const DEFAULT_PDD_RETRY_MAX_DELAY_MS = 5000;

const PDD_RATE_LIMIT_ERROR_CODES = new Set([429, 10015, 70031, 70032, 70033, 70034]);
const PDD_AUTH_ERROR_CODES = new Set([
  10002, 10003, 10004, 10005, 10006, 10010, 10011, 10012, 10013, 10014, 10019,
]);
const PDD_PERMISSION_ERROR_CODES = new Set([20001, 20002, 20003, 20004, 20010]);
const PDD_PARAM_ERROR_CODES = new Set([10001, 50001]);

const RATE_LIMIT_TEXT_REGEX =
  /rate[_\s-]?limit|qps|too\s+many\s+requests|throttl|frequency|调用频率|频次|频率过快|频率超限|调用次数超过|限流|请求过于频繁|访问过于频繁|并发超限/i;
const UPSTREAM_BUSY_TEXT_REGEX =
  /system\s+busy|service\s+unavailable|temporar(?:ily)?\s+unavailable|timeout|timed\s*out|系统繁忙|服务繁忙|稍后再试|请稍后重试|内部超时/i;
const AUTH_TEXT_REGEX =
  /invalid[_\s-]?(?:sign|client|token)|auth|unauthoriz|签名|鉴权|认证|授权失败|client_id|client_secret/i;
const PERMISSION_TEXT_REGEX = /permission|forbidden|access[_\s-]?denied|无权限|权限不足|未授权/i;
const PARAM_TEXT_REGEX =
  /invalid[_\s-]?(?:param|pid|goods_sign|goods_id)|missing[_\s-]?param|参数错误|参数非法|缺少参数|无效的/i;
const RETRYABLE_NETWORK_CODE_REGEX =
  /^(ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT)$/;
const RETRYABLE_NETWORK_MSG_REGEX =
  /fetch\s+failed|socket\s+hang\s+up|econnreset|econnrefused|etimedout|network|temporary\s+failure/i;

export interface PddAdapterRuntimeOptions {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

export interface PddClassifiedError {
  errorCode: string;
  errorMessage: string;
  retryable: boolean;
}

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

export interface PddErrorResponse {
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

type PddRequestOutcome =
  | { ok: true; data: PddApiResponse; retryCount: number }
  | { ok: false; errorCode: string; errorMessage: string; retryCount: number };

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function parseBoundedNumber(
  raw: string | number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
    return fallback;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
}

function parseRetryAfterSeconds(headers?: Headers): number | undefined {
  const raw = headers?.get?.('retry-after')?.trim();
  if (!raw || !/^\d+$/.test(raw)) {
    return undefined;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * 分类拼多多 HTTP 非 2xx 状态码：仅 429 / 408 / 5xx 允许重试
 */
export function classifyPddHttpStatus(status: number): PddClassifiedError {
  if (status === 429) {
    return { errorCode: 'HTTP_429', errorMessage: 'HTTP 429', retryable: true };
  }
  if (status === 408) {
    return { errorCode: 'HTTP_408', errorMessage: 'HTTP 408', retryable: true };
  }
  if (status >= 500 && status < 600) {
    return { errorCode: `HTTP_${status}`, errorMessage: `HTTP ${status}`, retryable: true };
  }
  return { errorCode: `HTTP_${status}`, errorMessage: `HTTP ${status}`, retryable: false };
}

/**
 * 分类拼多多业务 error_response：仅明确限流/QPS/系统繁忙允许重试，认证/权限/参数错误严禁重试
 */
export function classifyPddErrorResponse(err: PddErrorResponse): PddClassifiedError {
  const code = typeof err.error_code === 'number' ? err.error_code : undefined;
  const subCode = typeof err.sub_code === 'string' ? err.sub_code.trim() : '';
  const rawMessage = err.sub_msg?.trim() || err.error_msg?.trim() || '未知错误';
  const combined = `${code ?? ''} ${subCode} ${rawMessage}`;
  const detailLabel = `[${code ?? ''}/${subCode}] ${rawMessage}`;
  const errorMessage = sanitizeErrorSummary(detailLabel);

  if (
    (code !== undefined && PDD_RATE_LIMIT_ERROR_CODES.has(code)) ||
    RATE_LIMIT_TEXT_REGEX.test(combined)
  ) {
    return { errorCode: 'RATE_LIMIT', errorMessage, retryable: true };
  }

  if ((code !== undefined && PDD_AUTH_ERROR_CODES.has(code)) || AUTH_TEXT_REGEX.test(combined)) {
    return { errorCode: 'AUTH_ERROR', errorMessage, retryable: false };
  }

  if (
    (code !== undefined && PDD_PERMISSION_ERROR_CODES.has(code)) ||
    PERMISSION_TEXT_REGEX.test(combined)
  ) {
    return { errorCode: 'PERMISSION_DENIED', errorMessage, retryable: false };
  }

  if ((code !== undefined && PDD_PARAM_ERROR_CODES.has(code)) || PARAM_TEXT_REGEX.test(combined)) {
    return { errorCode: 'INVALID_PARAM', errorMessage, retryable: false };
  }

  if (UPSTREAM_BUSY_TEXT_REGEX.test(combined)) {
    return { errorCode: 'UPSTREAM_BUSY', errorMessage, retryable: true };
  }

  return {
    errorCode: code !== undefined ? `PDD_${code}` : 'PDD_API_ERROR',
    errorMessage,
    retryable: false,
  };
}

/**
 * 分类拼多多 fetch/网络层异常：仅超时和临时网络故障允许重试
 */
export function classifyPddNetworkError(error: unknown): PddClassifiedError {
  const errorMessage = sanitizeErrorSummary(error);
  const record =
    error && typeof error === 'object'
      ? (error as { name?: unknown; code?: unknown; cause?: { code?: unknown } })
      : undefined;
  const name = typeof record?.name === 'string' ? record.name : '';
  const code =
    typeof record?.code === 'string'
      ? record.code.toUpperCase()
      : typeof record?.cause?.code === 'string'
        ? record.cause.code.toUpperCase()
        : '';

  if (
    name === 'TimeoutError' ||
    name === 'AbortError' ||
    code === 'ETIMEDOUT' ||
    code === 'UND_ERR_CONNECT_TIMEOUT' ||
    code === 'UND_ERR_HEADERS_TIMEOUT' ||
    code === 'UND_ERR_BODY_TIMEOUT' ||
    /timeout|timed\s*out|aborted/i.test(errorMessage)
  ) {
    return { errorCode: 'TIMEOUT', errorMessage, retryable: true };
  }

  if (RETRYABLE_NETWORK_CODE_REGEX.test(code) || RETRYABLE_NETWORK_MSG_REGEX.test(errorMessage)) {
    return { errorCode: 'NETWORK_ERROR', errorMessage, retryable: true };
  }

  return { errorCode: 'REQUEST_ERROR', errorMessage, retryable: false };
}

/**
 * 计算指数退避 + 小幅正向抖动（[0, 25%]）等待毫秒数，封顶 maxDelayMs
 */
export function computePddRetryDelayMs(
  retryIndex: number,
  baseDelayMs: number,
  maxDelayMs: number,
  randomValue = Math.random(),
  retryAfterSeconds?: number,
): number {
  const safeBase = Math.max(0, baseDelayMs);
  const safeMax = Math.max(safeBase, maxDelayMs);
  const clampedRandom = Number.isFinite(randomValue) ? Math.min(1, Math.max(0, randomValue)) : 0;
  const exponential = Math.min(safeMax, safeBase * 2 ** Math.max(0, retryIndex));
  const jitter = Math.floor(exponential * 0.25 * clampedRandom);
  const computed = Math.min(safeMax, exponential + jitter);
  if (
    retryAfterSeconds !== undefined &&
    Number.isFinite(retryAfterSeconds) &&
    retryAfterSeconds > 0
  ) {
    return Math.min(safeMax, Math.max(computed, Math.trunc(retryAfterSeconds * 1000)));
  }
  return computed;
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
  private readonly nowFn: () => number;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly randomFn: () => number;
  private throttleChain: Promise<void> = Promise.resolve();
  private lastRequestStartedAtMs = 0;

  constructor(
    private readonly configService: ConfigService,
    @Optional() @Inject(PDD_ADAPTER_RUNTIME_OPTIONS) runtimeOptions?: PddAdapterRuntimeOptions,
  ) {
    this.nowFn = runtimeOptions?.now ?? (() => Date.now());
    this.sleepFn = runtimeOptions?.sleep ?? defaultSleep;
    this.randomFn = runtimeOptions?.random ?? (() => Math.random());
  }

  get isConfigured(): boolean {
    const clientId = this.configService.get<string>('PDD_CLIENT_ID');
    const secret = this.configService.get<string>('PDD_CLIENT_SECRET');
    return Boolean(clientId && secret);
  }

  get minIntervalMs(): number {
    return parseBoundedNumber(
      this.configService.get<string | number>('PDD_MIN_INTERVAL_MS', DEFAULT_PDD_MIN_INTERVAL_MS),
      DEFAULT_PDD_MIN_INTERVAL_MS,
      0,
      60_000,
    );
  }

  get maxRetries(): number {
    return parseBoundedNumber(
      this.configService.get<string | number>('PDD_MAX_RETRIES', DEFAULT_PDD_MAX_RETRIES),
      DEFAULT_PDD_MAX_RETRIES,
      0,
      MAX_ALLOWED_PDD_RETRIES,
    );
  }

  get retryBaseDelayMs(): number {
    return parseBoundedNumber(
      this.configService.get<string | number>(
        'PDD_RETRY_BASE_DELAY_MS',
        DEFAULT_PDD_RETRY_BASE_DELAY_MS,
      ),
      DEFAULT_PDD_RETRY_BASE_DELAY_MS,
      0,
      30_000,
    );
  }

  get retryMaxDelayMs(): number {
    return parseBoundedNumber(
      this.configService.get<string | number>(
        'PDD_RETRY_MAX_DELAY_MS',
        DEFAULT_PDD_RETRY_MAX_DELAY_MS,
      ),
      DEFAULT_PDD_RETRY_MAX_DELAY_MS,
      0,
      60_000,
    );
  }

  async searchByKeyword(keyword: string, limit = 10): Promise<NormalizedOffer[]> {
    const result = await this.searchByKeywordWithMeta(keyword, limit);
    return result.offers;
  }

  async searchByKeywordWithMeta(keyword: string, limit = 10): Promise<AdapterSearchResult> {
    const startedAtMs = this.nowFn();
    const normalizedKeyword = keyword.trim();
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
    const safeLimit = Number.isFinite(limit) ? Math.floor(limit) : 10;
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
      this.logger.debug(`PddAdapter 未配置凭据，跳过关键词检索: ${normalizedKeyword}`);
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

    const outcome = await this.requestWithOutcome('pdd.ddk.goods.search', businessParams);
    const durationMs = Math.max(0, this.nowFn() - startedAtMs);
    if (!outcome.ok) {
      return {
        offers: [],
        stat: {
          platform: this.platform,
          status: 'error',
          rawCount: 0,
          durationMs,
          retryCount: outcome.retryCount,
          errorCode: outcome.errorCode,
          errorMessage: outcome.errorMessage,
        },
      };
    }

    const items = outcome.data?.goods_search_response?.goods_list ?? [];
    const offers = items
      .map(mapPddItemToOffer)
      .filter((offer): offer is NormalizedOffer => offer !== null)
      .slice(0, safeLimit);

    return {
      offers,
      stat: {
        platform: this.platform,
        status: 'ok',
        rawCount: offers.length,
        durationMs,
        retryCount: outcome.retryCount,
      },
    };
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

  /**
   * 串行节流门控：确保同一适配器实例上连续发往拼多多网关的请求至少间隔 PDD_MIN_INTERVAL_MS，
   * 并在释放队列前同步启动当次网络请求以避免并发微任务乱序
   */
  private async scheduleThrottled<T>(action: () => Promise<T>): Promise<T> {
    const intervalMs = this.minIntervalMs;
    if (intervalMs <= 0) {
      return action();
    }
    const previous = this.throttleChain;
    let release!: () => void;
    this.throttleChain = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    let actionPromise: Promise<T>;
    try {
      const now = this.nowFn();
      if (this.lastRequestStartedAtMs > 0) {
        const waitMs = intervalMs - (now - this.lastRequestStartedAtMs);
        if (waitMs > 0) {
          await this.sleepFn(waitMs);
        }
      }
      this.lastRequestStartedAtMs = this.nowFn();
      actionPromise = action();
    } finally {
      release();
    }
    return actionPromise;
  }

  private async request(
    type: string,
    businessParams: Record<string, string>,
  ): Promise<PddApiResponse | null> {
    const outcome = await this.requestWithOutcome(type, businessParams);
    return outcome.ok ? outcome.data : null;
  }

  private async requestWithOutcome(
    type: string,
    businessParams: Record<string, string>,
  ): Promise<PddRequestOutcome> {
    const clientId = this.configService.get<string>('PDD_CLIENT_ID') ?? '';
    const clientSecret = this.configService.get<string>('PDD_CLIENT_SECRET') ?? '';
    const apiUrl = this.configService.get<string>('PDD_API_URL')?.trim() || DEFAULT_PDD_API_URL;
    const timeoutMs = Number(
      this.configService.get<string | number>('PDD_TIMEOUT_MS', DEFAULT_TIMEOUT_MS),
    );
    const maxRetries = this.maxRetries;
    const maxAttempts = maxRetries + 1;
    const baseDelayMs = this.retryBaseDelayMs;
    const maxDelayMs = this.retryMaxDelayMs;

    let retryCount = 0;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      let failure: PddClassifiedError;
      let retryAfterSeconds: number | undefined;

      try {
        const response = await this.scheduleThrottled(() => {
          const params: Record<string, string> = {
            type,
            client_id: clientId,
            timestamp: String(Math.floor(this.nowFn() / 1000)),
            data_type: 'JSON',
            version: 'V1',
            ...businessParams,
          };
          params.sign = signPddParams(params, clientSecret);

          return fetch(apiUrl, {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded;charset=utf-8' },
            body: new URLSearchParams(params).toString(),
            signal: AbortSignal.timeout(
              Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS,
            ),
          });
        });

        if (!response.ok) {
          failure = classifyPddHttpStatus(response.status);
          retryAfterSeconds = parseRetryAfterSeconds(response.headers);
        } else {
          const payload = (await response.json()) as PddApiResponse;
          if (payload?.error_response) {
            failure = classifyPddErrorResponse(payload.error_response);
          } else {
            return { ok: true, data: payload, retryCount };
          }
        }
      } catch (error) {
        failure = classifyPddNetworkError(error);
      }

      if (failure.retryable && attempt < maxAttempts) {
        const delayMs = computePddRetryDelayMs(
          retryCount,
          baseDelayMs,
          maxDelayMs,
          this.randomFn(),
          retryAfterSeconds,
        );
        retryCount += 1;
        this.logger.warn(
          `PDD API 可重试错误 (${type}) attempt=${attempt}/${maxAttempts} code=${failure.errorCode} delayMs=${delayMs} reason="${failure.errorMessage}"`,
        );
        if (delayMs > 0) {
          await this.sleepFn(delayMs);
        }
        continue;
      }

      this.logger.warn(
        `PDD API 请求失败 (${type}) attempts=${attempt} retries=${retryCount} code=${failure.errorCode} reason="${failure.errorMessage}"`,
      );
      return {
        ok: false,
        errorCode: failure.errorCode,
        errorMessage: failure.errorMessage,
        retryCount,
      };
    }

    return {
      ok: false,
      errorCode: 'REQUEST_ERROR',
      errorMessage: 'PDD API 请求异常终止',
      retryCount,
    };
  }
}
