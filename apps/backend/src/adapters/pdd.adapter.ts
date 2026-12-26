import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger, Optional, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CurrencyCode, ItemCondition, JumpType, PlatformCode } from '@toy-price/api-types';
import { sanitizeErrorSummary } from '../common/error-sanitize.util';
import { RedisService } from '../redis/redis.service';
import { normalizeHttpImageUrl } from './image-url.util';
import type {
  AdapterFetchResult,
  AdapterSearchOptions,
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
export const DEFAULT_PDD_DUO_LIMIT_COOLDOWN_MS = 1_800_000;
const MAX_ALLOWED_PDD_DUO_LIMIT_COOLDOWN_MS = 86_400_000;
export const PDD_DUO_LIMIT_COOLDOWN_REDIS_KEY = 'pdd:circuit:duo_limit_until_ms';
export const PDD_DUO_ID_RESTRICTED_ERROR_CODE = 'DUO_ID_RESTRICTED';
export const PDD_CIRCUIT_OPEN_DUO_LIMIT_ERROR_CODE = 'CIRCUIT_OPEN_DUO_LIMIT';

const PDD_RATE_LIMIT_ERROR_CODES = new Set([429, 10015, 70031, 70032, 70033, 70034]);
const PDD_AUTH_ERROR_CODES = new Set([
  10002, 10003, 10004, 10005, 10006, 10010, 10011, 10012, 10013, 10014, 10019,
]);
const PDD_PERMISSION_ERROR_CODES = new Set([20001, 20002, 20003, 20004, 20010]);
const PDD_PARAM_ERROR_CODES = new Set([10001, 50001]);

const DUO_ID_RESTRICTED_SUB_CODE = '40009';
const DUO_ID_RESTRICTED_SUB_CODE_REGEX = /\b40009\b/;
const DUO_ID_RESTRICTED_TEXT_REGEX =
  /被限制使用|出单较少|大量调取商品接口|duo\s*id.{0,24}(?:限制|禁用|受限)/i;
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
  coupon_min_order_amount?: number;
  has_coupon?: boolean;
  goods_thumbnail_url?: string;
  goods_image_url?: string;
}

export interface PddErrorResponse {
  error_code?: number;
  error_msg?: string;
  sub_code?: string | number;
  sub_msg?: string;
}

interface PddApiResponse {
  error_response?: PddErrorResponse;
  goods_search_response?: {
    goods_list?: PddGoodsItem[];
    list_id?: string;
    search_id?: string;
    total_count?: number | string;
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
  | { ok: false; skipped?: true; errorCode: string; errorMessage: string; retryCount: number };

interface PddRequestOptions {
  /** 是否受 duoId 商品接口冷却熔断门控约束（商品搜索/详情开启，推广转链豁免） */
  respectDuoLimitCooldown?: boolean;
  /** 是否在触发 50001/40009 时开启冷却或在成功后清除冷却 */
  manageDuoLimitCooldown?: boolean;
}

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
 * 判断拼多多 error_response 是否属于账号级 duoId 限流/低转化率受限（50001/40009）
 */
export function isPddDuoIdRestrictedError(err: PddErrorResponse): boolean {
  const code = typeof err.error_code === 'number' ? err.error_code : undefined;
  const subCode =
    err.sub_code !== undefined && err.sub_code !== null ? String(err.sub_code).trim() : '';
  const rawMessage = [err.sub_msg?.trim(), err.error_msg?.trim()].filter(Boolean).join(' ');

  if (code === 50001 && subCode === DUO_ID_RESTRICTED_SUB_CODE) {
    return true;
  }
  if (code === 50001 && DUO_ID_RESTRICTED_SUB_CODE_REGEX.test(rawMessage)) {
    return true;
  }
  if (DUO_ID_RESTRICTED_TEXT_REGEX.test(rawMessage)) {
    return true;
  }
  return false;
}

/**
 * 分类拼多多业务 error_response：仅明确限流/QPS/系统繁忙允许重试，认证/权限/参数/duoId 受限错误严禁重试
 */
export function classifyPddErrorResponse(err: PddErrorResponse): PddClassifiedError {
  const code = typeof err.error_code === 'number' ? err.error_code : undefined;
  const subCode =
    err.sub_code !== undefined && err.sub_code !== null ? String(err.sub_code).trim() : '';
  const rawMessage = err.sub_msg?.trim() || err.error_msg?.trim() || '未知错误';
  const combined = `${code ?? ''} ${subCode} ${rawMessage}`;
  const detailLabel = `[${code ?? ''}/${subCode}] ${rawMessage}`;
  const errorMessage = sanitizeErrorSummary(detailLabel);

  // 优先识别账号级 duoId 50001/40009 限制，避免落入通用 50001 INVALID_PARAM 或可重试限流分支
  if (isPddDuoIdRestrictedError(err)) {
    return {
      errorCode: PDD_DUO_ID_RESTRICTED_ERROR_CODE,
      errorMessage,
      retryable: false,
    };
  }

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
  const rawMinOrderAmount = item.coupon_min_order_amount;
  const hasMinOrderAmount =
    rawMinOrderAmount !== undefined &&
    rawMinOrderAmount !== null &&
    String(rawMinOrderAmount).trim() !== '';
  const couponMinOrderAmountCents = hasMinOrderAmount ? Number(rawMinOrderAmount) : 0;
  const meetsCouponThreshold =
    !hasMinOrderAmount ||
    (Number.isFinite(couponMinOrderAmountCents) &&
      (couponMinOrderAmountCents <= 0 || groupPriceCents >= couponMinOrderAmountCents));
  const canApplyCoupon =
    item.has_coupon !== false &&
    Number.isFinite(couponDiscountCents) &&
    couponDiscountCents > 0 &&
    meetsCouponThreshold;
  const finalPriceCents = canApplyCoupon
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
export class PddAdapter implements PlatformAdapter, OnModuleInit {
  readonly platform = PlatformCode.PINDUODUO;
  private readonly logger = new Logger(PddAdapter.name);
  private readonly nowFn: () => number;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly randomFn: () => number;
  private throttleChain: Promise<void> = Promise.resolve();
  private lastRequestStartedAtMs = 0;
  private duoLimitCooldownUntilMs = 0;
  private duoLimitCooldownPersisted = false;

  constructor(
    private readonly configService: ConfigService,
    @Optional() @Inject(PDD_ADAPTER_RUNTIME_OPTIONS) runtimeOptions?: PddAdapterRuntimeOptions,
    @Optional() private readonly redisService?: RedisService,
  ) {
    this.nowFn = runtimeOptions?.now ?? (() => Date.now());
    this.sleepFn = runtimeOptions?.sleep ?? defaultSleep;
    this.randomFn = runtimeOptions?.random ?? (() => Math.random());
  }

  async onModuleInit(): Promise<void> {
    await this.syncDuoLimitCooldownFromRedis(true);
  }

  get isConfigured(): boolean {
    const clientId = this.configService.get<string>('PDD_CLIENT_ID')?.trim();
    const secret = this.configService.get<string>('PDD_CLIENT_SECRET')?.trim();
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

  get duoLimitCooldownMs(): number {
    return parseBoundedNumber(
      this.configService.get<string | number>(
        'PDD_DUO_LIMIT_COOLDOWN_MS',
        DEFAULT_PDD_DUO_LIMIT_COOLDOWN_MS,
      ),
      DEFAULT_PDD_DUO_LIMIT_COOLDOWN_MS,
      0,
      MAX_ALLOWED_PDD_DUO_LIMIT_COOLDOWN_MS,
    );
  }

  /**
   * 查询账号级 duoId 熔断冷却剩余时长（毫秒；0 表示未处于熔断冷却）
   */
  getDuoLimitCooldownRemainingMs(): number {
    return this.getActiveDuoLimitCooldownRemainingMs();
  }

  /**
   * 查询账号级 duoId 熔断冷却截止时间戳（毫秒；0 表示未处于熔断冷却）
   */
  getDuoLimitCooldownUntilMs(): number {
    return this.getActiveDuoLimitCooldownRemainingMs() > 0 ? this.duoLimitCooldownUntilMs : 0;
  }

  /**
   * 检查账号级 duoId 冷却窗口是否生效；若已到期（now >= cooldownUntil）自动重置
   */
  private getActiveDuoLimitCooldownRemainingMs(): number {
    if (this.duoLimitCooldownUntilMs <= 0) {
      return 0;
    }
    const nowMs = this.nowFn();
    if (nowMs >= this.duoLimitCooldownUntilMs) {
      this.duoLimitCooldownUntilMs = 0;
      return 0;
    }
    return this.duoLimitCooldownUntilMs - nowMs;
  }

  private async syncDuoLimitCooldownFromRedis(logOnRestore = false): Promise<void> {
    if (!this.redisService || this.duoLimitCooldownMs <= 0) {
      return;
    }
    if (this.getActiveDuoLimitCooldownRemainingMs() > 0) {
      return;
    }
    try {
      const stored = await this.redisService.getJson<number | { untilMs?: number }>(
        PDD_DUO_LIMIT_COOLDOWN_REDIS_KEY,
      );
      const parsedUntilMs =
        typeof stored === 'number'
          ? stored
          : stored && typeof stored === 'object' && typeof stored.untilMs === 'number'
            ? stored.untilMs
            : 0;
      const nowMs = this.nowFn();
      if (Number.isFinite(parsedUntilMs) && parsedUntilMs > nowMs) {
        const clampedUntilMs = Math.min(
          Math.trunc(parsedUntilMs),
          nowMs + MAX_ALLOWED_PDD_DUO_LIMIT_COOLDOWN_MS,
        );
        this.duoLimitCooldownUntilMs = clampedUntilMs;
        this.duoLimitCooldownPersisted = true;
        if (logOnRestore) {
          this.logger.warn(
            `已从 Redis 恢复 PDD duoId 熔断冷却状态 remainingMs=${clampedUntilMs - nowMs} cooldownUntil=${new Date(clampedUntilMs).toISOString()}`,
          );
        }
      }
    } catch (error) {
      this.logger.warn(
        `读取 PDD duoId 熔断冷却状态失败，降级使用进程内状态: ${sanitizeErrorSummary(error)}`,
      );
    }
  }

  private async openDuoLimitCooldown(type: string, sanitizedReason: string): Promise<number> {
    const cooldownMs = this.duoLimitCooldownMs;
    if (cooldownMs <= 0) {
      return 0;
    }
    const nowMs = this.nowFn();
    const wasAlreadyOpen = this.duoLimitCooldownUntilMs > nowMs;
    const nextUntilMs = nowMs + cooldownMs;
    this.duoLimitCooldownUntilMs = nextUntilMs;
    if (this.redisService) {
      const ttlSeconds = Math.max(1, Math.ceil(cooldownMs / 1000));
      try {
        await this.redisService.setJson(PDD_DUO_LIMIT_COOLDOWN_REDIS_KEY, nextUntilMs, ttlSeconds);
        this.duoLimitCooldownPersisted = true;
      } catch (error) {
        this.logger.warn(
          `持久化 PDD duoId 熔断冷却状态到 Redis 失败，保持进程内冷却: ${sanitizeErrorSummary(error)}`,
        );
      }
    }
    if (!wasAlreadyOpen) {
      this.logger.warn(
        `PDD duoId 熔断冷却已开启 (${type}) code=${PDD_DUO_ID_RESTRICTED_ERROR_CODE} cooldownMs=${cooldownMs} cooldownUntil=${new Date(nextUntilMs).toISOString()} reason="${sanitizedReason}"`,
      );
    } else {
      this.logger.debug(
        `PDD duoId 熔断冷却已顺延 (${type}) cooldownUntil=${new Date(nextUntilMs).toISOString()}`,
      );
    }
    return cooldownMs;
  }

  private async clearDuoLimitCooldown(): Promise<void> {
    const shouldClearRedis = this.duoLimitCooldownUntilMs > 0 || this.duoLimitCooldownPersisted;
    this.duoLimitCooldownUntilMs = 0;
    this.duoLimitCooldownPersisted = false;
    if (shouldClearRedis && this.redisService) {
      try {
        await this.redisService.del(PDD_DUO_LIMIT_COOLDOWN_REDIS_KEY);
      } catch (error) {
        this.logger.warn(`清理 Redis 中 PDD duoId 熔断冷却键失败: ${sanitizeErrorSummary(error)}`);
      }
    }
  }

  private buildDuoLimitCircuitOpenOutcome(remainingMs: number): PddRequestOutcome {
    const remainingSec = Math.max(1, Math.ceil(remainingMs / 1000));
    return {
      ok: false,
      skipped: true,
      errorCode: PDD_CIRCUIT_OPEN_DUO_LIMIT_ERROR_CODE,
      errorMessage: `PDD duoId 熔断冷却中（剩余约 ${remainingSec}s）`,
      retryCount: 0,
    };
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

    if (this.getActiveDuoLimitCooldownRemainingMs() === 0) {
      await this.syncDuoLimitCooldownFromRedis();
    }
    const remainingCooldownMs = this.getActiveDuoLimitCooldownRemainingMs();
    if (remainingCooldownMs > 0) {
      const skipped = this.buildDuoLimitCircuitOpenOutcome(remainingCooldownMs);
      return {
        offers: [],
        stat: {
          platform: this.platform,
          status: 'skipped',
          rawCount: 0,
          durationMs: 0,
          retryCount: 0,
          errorCode: skipped.ok ? undefined : skipped.errorCode,
          errorMessage: skipped.ok ? undefined : skipped.errorMessage,
        },
      };
    }

    const page =
      options?.page !== undefined && Number.isFinite(options.page) && Math.trunc(options.page) >= 1
        ? Math.trunc(options.page)
        : 1;
    const requestListId =
      typeof options?.listId === 'string' && options.listId.trim()
        ? options.listId.trim()
        : undefined;
    // 拼多多 pdd.ddk.goods.search 要求 page_size 取值范围为 10-100
    const effectivePageSize = Math.min(Math.max(safeLimit, 10), 100);
    const pid = this.configService.get<string>('PDD_PID')?.trim();
    const customParameters =
      this.configService.get<string>('PDD_CUSTOM_PARAMETERS')?.trim() ||
      DEFAULT_PDD_CUSTOM_PARAMETERS;
    const businessParams: Record<string, string> = {
      keyword: normalizedKeyword,
      page: String(page),
      page_size: String(effectivePageSize),
      ...(requestListId ? { list_id: requestListId } : {}),
      ...(pid ? { pid, custom_parameters: customParameters } : {}),
    };

    const outcome = await this.requestWithOutcome('pdd.ddk.goods.search', businessParams, {
      respectDuoLimitCooldown: true,
      manageDuoLimitCooldown: true,
    });
    const durationMs = Math.max(0, this.nowFn() - startedAtMs);
    if (!outcome.ok) {
      return {
        offers: [],
        stat: {
          platform: this.platform,
          status: outcome.skipped ? 'skipped' : 'error',
          rawCount: 0,
          durationMs: outcome.skipped ? 0 : durationMs,
          retryCount: outcome.retryCount,
          errorCode: outcome.errorCode,
          errorMessage: outcome.errorMessage,
        },
      };
    }

    const searchResp = outcome.data?.goods_search_response;
    const items = Array.isArray(searchResp?.goods_list) ? searchResp.goods_list : [];
    const upstreamRawCount = items.length;
    const responseListId =
      typeof searchResp?.list_id === 'string' && searchResp.list_id.trim()
        ? searchResp.list_id.trim()
        : undefined;
    const responseSearchId =
      typeof searchResp?.search_id === 'string' && searchResp.search_id.trim()
        ? searchResp.search_id.trim()
        : undefined;
    const rawTotalCount = searchResp?.total_count;
    let totalCount: number | undefined;
    if (typeof rawTotalCount === 'number' && Number.isFinite(rawTotalCount) && rawTotalCount >= 0) {
      totalCount = Math.trunc(rawTotalCount);
    } else if (typeof rawTotalCount === 'string' && rawTotalCount.trim() !== '') {
      const parsedTotal = Number(rawTotalCount.trim());
      if (Number.isFinite(parsedTotal) && parsedTotal >= 0) {
        totalCount = Math.trunc(parsedTotal);
      }
    }

    let hasMore: boolean | undefined;
    if (upstreamRawCount === 0) {
      hasMore = false;
    } else if (totalCount !== undefined && totalCount > 0) {
      hasMore = page * effectivePageSize < totalCount;
    }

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
        upstreamRawCount,
        ...(responseListId ? { listId: responseListId } : {}),
        ...(responseSearchId ? { searchId: responseSearchId } : {}),
        ...(totalCount !== undefined ? { totalCount } : {}),
        ...(hasMore !== undefined ? { hasMore } : {}),
        durationMs,
        retryCount: outcome.retryCount,
      },
    };
  }

  async fetchByExternalId(externalItemId: string): Promise<NormalizedOffer | null> {
    const result = await this.fetchByExternalIdWithMeta(externalItemId);
    return result.offer;
  }

  async fetchByExternalIdWithMeta(externalItemId: string): Promise<AdapterFetchResult> {
    const normalizedId = externalItemId.trim();
    if (!normalizedId) {
      return { status: 'skipped', offer: null, errorCode: 'EMPTY_ID' };
    }
    if (!this.isConfigured) {
      this.logger.debug(`PddAdapter 未配置凭据，跳过商品查询: ${normalizedId}`);
      return { status: 'skipped', offer: null, errorCode: 'NOT_CONFIGURED' };
    }
    if (this.getActiveDuoLimitCooldownRemainingMs() === 0) {
      await this.syncDuoLimitCooldownFromRedis();
    }
    const remainingCooldownMs = this.getActiveDuoLimitCooldownRemainingMs();
    if (remainingCooldownMs > 0) {
      const skipped = this.buildDuoLimitCircuitOpenOutcome(remainingCooldownMs);
      return {
        status: 'skipped',
        offer: null,
        errorCode: skipped.ok ? PDD_CIRCUIT_OPEN_DUO_LIMIT_ERROR_CODE : skipped.errorCode,
        errorMessage: skipped.ok ? undefined : skipped.errorMessage,
      };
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

    const outcome = await this.requestWithOutcome('pdd.ddk.goods.detail', businessParams, {
      respectDuoLimitCooldown: true,
      manageDuoLimitCooldown: true,
    });
    if (!outcome.ok) {
      return {
        status: outcome.skipped ? 'skipped' : 'error',
        offer: null,
        errorCode: outcome.errorCode,
        errorMessage: outcome.errorMessage,
      };
    }

    const items = outcome.data?.goods_detail_response?.goods_details ?? [];
    const first = items[0];
    const offer = first ? mapPddItemToOffer(first) : null;
    if (!offer) {
      return { status: 'not_found', offer: null };
    }
    return { status: 'ok', offer };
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

    // 推广转链接口（pdd.ddk.goods.promotion.url.generate）豁免商品接口 50001/40009 冷却熔断：
    // 1) 40009 限制针对高频调取商品检索/详情接口但出单较少，推广转链是促成用户真实下单、恢复转化的唯一路径；
    // 2) 该方法仅在用户点击商品跳转时按需低频调用且具备 Redis 缓存，不参与批量抓取循环；
    // 3) 转链成功不提前解除商品接口冷却（两者配额策略独立）。
    const data = await this.request('pdd.ddk.goods.promotion.url.generate', businessParams, {
      respectDuoLimitCooldown: false,
      manageDuoLimitCooldown: false,
    });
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
  private async scheduleThrottled<T>(
    action: () => Promise<T>,
    beforeExecute?: () => T | undefined,
  ): Promise<T> {
    const intervalMs = this.minIntervalMs;
    if (intervalMs <= 0) {
      const skipped = beforeExecute?.();
      if (skipped !== undefined) {
        return skipped;
      }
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
      const skippedBeforeWait = beforeExecute?.();
      if (skippedBeforeWait !== undefined) {
        return skippedBeforeWait;
      }
      const now = this.nowFn();
      if (this.lastRequestStartedAtMs > 0) {
        const waitMs = intervalMs - (now - this.lastRequestStartedAtMs);
        if (waitMs > 0) {
          await this.sleepFn(waitMs);
        }
      }
      const skippedAfterWait = beforeExecute?.();
      if (skippedAfterWait !== undefined) {
        return skippedAfterWait;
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
    options: PddRequestOptions = {},
  ): Promise<PddApiResponse | null> {
    const outcome = await this.requestWithOutcome(type, businessParams, options);
    return outcome.ok ? outcome.data : null;
  }

  private async requestWithOutcome(
    type: string,
    businessParams: Record<string, string>,
    options: PddRequestOptions = {},
  ): Promise<PddRequestOutcome> {
    const respectCooldown = options.respectDuoLimitCooldown ?? false;
    const manageCooldown = options.manageDuoLimitCooldown ?? false;

    if (respectCooldown) {
      if (this.getActiveDuoLimitCooldownRemainingMs() === 0) {
        await this.syncDuoLimitCooldownFromRedis();
      }
      const remainingMs = this.getActiveDuoLimitCooldownRemainingMs();
      if (remainingMs > 0) {
        return this.buildDuoLimitCircuitOpenOutcome(remainingMs);
      }
    }

    const clientId = this.configService.get<string>('PDD_CLIENT_ID')?.trim() ?? '';
    const clientSecret = this.configService.get<string>('PDD_CLIENT_SECRET')?.trim() ?? '';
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
        const throttledResult = await this.scheduleThrottled<
          | { skipped: true; outcome: PddRequestOutcome }
          | { skipped: false; response: Awaited<ReturnType<typeof fetch>> }
        >(
          async () => {
            const params: Record<string, string> = {
              type,
              client_id: clientId,
              timestamp: String(Math.floor(this.nowFn() / 1000)),
              data_type: 'JSON',
              version: 'V1',
              ...businessParams,
            };
            params.sign = signPddParams(params, clientSecret);

            const response = await fetch(apiUrl, {
              method: 'POST',
              headers: { 'content-type': 'application/x-www-form-urlencoded;charset=utf-8' },
              body: new URLSearchParams(params).toString(),
              signal: AbortSignal.timeout(
                Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS,
              ),
            });
            return { skipped: false, response };
          },
          respectCooldown
            ? () => {
                const remainingMs = this.getActiveDuoLimitCooldownRemainingMs();
                if (remainingMs > 0) {
                  return {
                    skipped: true,
                    outcome: this.buildDuoLimitCircuitOpenOutcome(remainingMs),
                  };
                }
                return undefined;
              }
            : undefined,
        );

        if (throttledResult.skipped) {
          return throttledResult.outcome;
        }

        const { response } = throttledResult;
        if (!response.ok) {
          failure = classifyPddHttpStatus(response.status);
          retryAfterSeconds = parseRetryAfterSeconds(response.headers);
        } else {
          const payload = (await response.json()) as PddApiResponse;
          if (payload?.error_response) {
            failure = classifyPddErrorResponse(payload.error_response);
          } else {
            if (manageCooldown) {
              await this.clearDuoLimitCooldown();
            }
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

      if (manageCooldown && failure.errorCode === PDD_DUO_ID_RESTRICTED_ERROR_CODE) {
        const openedMs = await this.openDuoLimitCooldown(type, failure.errorMessage);
        if (openedMs === 0) {
          this.logger.warn(
            `PDD API 请求失败 (${type}) attempts=${attempt} retries=${retryCount} code=${failure.errorCode} reason="${failure.errorMessage}"`,
          );
        }
      } else {
        this.logger.warn(
          `PDD API 请求失败 (${type}) attempts=${attempt} retries=${retryCount} code=${failure.errorCode} reason="${failure.errorMessage}"`,
        );
      }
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
