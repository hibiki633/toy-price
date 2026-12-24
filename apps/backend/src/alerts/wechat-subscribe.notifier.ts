import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sanitizeErrorSummary } from '../common/error-sanitize.util';
import { RedisService } from '../redis/redis.service';
import {
  LogPriceAlertNotifier,
  type NotifyResult,
  type PriceAlertNotification,
  type PriceAlertNotifier,
  type PriceAlertReason,
} from './price-alert-notifier.interface';

const DEFAULT_WECHAT_API_URL = 'https://api.weixin.qq.com';
const DEFAULT_WECHAT_TIMEOUT_MS = 5000;
const DEFAULT_PAGE_TEMPLATE = 'pages/detail/index?id={productId}';
const TOKEN_REFRESH_BUFFER_SECONDS = 300;
const TOKEN_MIN_TTL_SECONDS = 60;
const TOKEN_LOCK_TTL_SECONDS = 10;

interface WechatStableTokenResponse {
  access_token?: string;
  expires_in?: number;
  errcode?: number;
  errmsg?: string;
}

interface WechatSubscribeSendResponse {
  errcode?: number;
  errmsg?: string;
  msgid?: string | number;
}

interface CachedToken {
  accessToken: string;
  expiresAtMs: number;
}

/** 金额格式化：整数“分”转为微信 amount 字段（如 19900 -> "199.00元"），无浮点比较 */
export function formatWechatAmount(cnyPriceCents: number): string {
  const safeCents = Math.max(0, Math.round(cnyPriceCents));
  const yuan = Math.floor(safeCents / 100);
  const fen = String(safeCents % 100).padStart(2, '0');
  return `${yuan}.${fen}元`;
}

/**
 * 微信 thing 字段格式化：
 * - 去除控制字符与换行
 * - 纯数字补前缀（微信禁止 thing 为纯数字）
 * - 按 Unicode 码点截断至 maxLen（避免切坏 emoji 代理对）
 */
export function formatWechatThing(raw: string, maxLen = 20): string {
  const withoutControls = Array.from(raw)
    .map((ch) => {
      const code = ch.codePointAt(0) ?? 0;
      return code < 0x20 || code === 0x7f ? ' ' : ch;
    })
    .join('');
  const cleaned = withoutControls.replace(/\s+/g, ' ').trim();
  if (!cleaned) return '玩具商品';
  const safeText = /^\d+$/.test(cleaned) ? `商品 ${cleaned}` : cleaned;
  return Array.from(safeText).slice(0, maxLen).join('');
}

/** 微信 time 字段格式化：固定 UTC+8，输出 `YYYY年MM月DD日 HH:mm` */
export function formatWechatTime(date: Date): string {
  const cst = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  const year = cst.getUTCFullYear();
  const month = String(cst.getUTCMonth() + 1).padStart(2, '0');
  const day = String(cst.getUTCDate()).padStart(2, '0');
  const hour = String(cst.getUTCHours()).padStart(2, '0');
  const minute = String(cst.getUTCMinutes()).padStart(2, '0');
  return `${year}年${month}月${day}日 ${hour}:${minute}`;
}

/** 对日志中的 openId 做脱敏（保留前 4 后 4） */
export function maskOpenId(openId: string): string {
  if (openId.length <= 12) return '***';
  return `${openId.slice(0, 4)}****${openId.slice(-4)}`;
}

function formatReasonLabel(reason: PriceAlertReason): string {
  switch (reason) {
    case 'big_drop':
      return '大幅降价突破提醒';
    case 'cooldown_passed':
      return '已过冷却再次提醒';
    case 'first_hit':
    default:
      return '首次达到目标价';
  }
}

/**
 * 微信小程序订阅消息通知器
 * - 使用官方推荐 POST /cgi-bin/stable_token（force_refresh: false），避免多实例互相顶掉 token
 * - Redis key 按 appId 隔离，辅以进程内 singleflight 防并发刷新雪崩
 * - 仅在 42001（token 过期）时重读 Redis 并在必要时刷新重试 1 次
 * - 未完整配置凭据/模板 ID 时自动委托 LogPriceAlertNotifier 降级
 */
@Injectable()
export class WechatSubscribeNotifier implements PriceAlertNotifier {
  readonly channel = 'wechat_subscribe';
  private readonly logger = new Logger(WechatSubscribeNotifier.name);
  private memoryToken: { appId: string; token: CachedToken } | null = null;
  private readonly inflightTokenPromises = new Map<string, Promise<string | null>>();

  constructor(
    private readonly configService: ConfigService,
    private readonly redisService: RedisService,
    private readonly fallbackNotifier: LogPriceAlertNotifier,
  ) {}

  private getCredentials(): {
    appId: string;
    appSecret: string;
    templateId: string;
    apiUrl: string;
    timeoutMs: number;
    pageTemplate: string;
    miniprogramState: 'developer' | 'trial' | 'formal';
    nodeEnv: string;
  } {
    const appId = this.configService.get<string>('WECHAT_APP_ID', '').trim();
    const appSecret = this.configService.get<string>('WECHAT_APP_SECRET', '').trim();
    const templateId = this.configService.get<string>('WECHAT_SUBSCRIBE_TEMPLATE_ID', '').trim();
    const apiUrl = (
      this.configService.get<string>('WECHAT_API_URL', DEFAULT_WECHAT_API_URL).trim() ||
      DEFAULT_WECHAT_API_URL
    ).replace(/\/+$/, '');
    const rawTimeout = Number(
      this.configService.get<string | number>('WECHAT_TIMEOUT_MS', DEFAULT_WECHAT_TIMEOUT_MS),
    );
    const timeoutMs =
      Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : DEFAULT_WECHAT_TIMEOUT_MS;
    const pageTemplate = (
      this.configService
        .get<string>('WECHAT_SUBSCRIBE_PAGE_TEMPLATE', DEFAULT_PAGE_TEMPLATE)
        .trim() || DEFAULT_PAGE_TEMPLATE
    ).replace(/^\/+/, '');
    const nodeEnv = this.configService.get<string>('NODE_ENV', 'development');
    const configuredState = this.configService
      .get<string>('WECHAT_MINIPROGRAM_STATE', '')
      .trim() as 'developer' | 'trial' | 'formal' | '';
    const miniprogramState: 'developer' | 'trial' | 'formal' =
      configuredState === 'developer' || configuredState === 'trial' || configuredState === 'formal'
        ? configuredState
        : nodeEnv === 'production'
          ? 'formal'
          : 'trial';

    return {
      appId,
      appSecret,
      templateId,
      apiUrl,
      timeoutMs,
      pageTemplate,
      miniprogramState,
      nodeEnv,
    };
  }

  private getTokenCacheKey(appId: string): string {
    return `wechat:access_token:${appId}`;
  }

  async send(payload: PriceAlertNotification): Promise<NotifyResult> {
    const creds = this.getCredentials();
    if (!creds.appId || !creds.appSecret || !creds.templateId) {
      return this.fallbackNotifier.send(payload);
    }

    const openId = payload.recipientOpenId?.trim();
    if (!openId) {
      this.logger.warn(`微信订阅消息缺少 recipientOpenId dedupeKey=${payload.dedupeKey}`);
      return { ok: false, errorCode: 'MISSING_OPEN_ID' };
    }

    if (creds.nodeEnv !== 'production' && openId.startsWith('dev_')) {
      this.logger.log(
        `[WeChat订阅消息开发跳过] dedupeKey=${payload.dedupeKey} openId=${maskOpenId(openId)}`,
      );
      return { ok: true, messageId: `dev_skip:${payload.dedupeKey}` };
    }

    const token = await this.getAccessToken(creds);
    if (!token) {
      return { ok: false, errorCode: 'TOKEN_ERROR' };
    }

    const firstAttempt = await this.postSubscribeMessage(creds, token, openId, payload);
    if (firstAttempt.errorCode !== '42001') {
      return firstAttempt;
    }

    // 42001：先清本地内存并重读 Redis，若其他实例已刷新则直接复用，避免无谓刷新
    this.memoryToken = null;
    const cacheKey = this.getTokenCacheKey(creds.appId);
    const redisCached = await this.redisService.getJson<CachedToken>(cacheKey);
    const nextToken =
      redisCached && redisCached.accessToken !== token && redisCached.expiresAtMs > Date.now()
        ? redisCached.accessToken
        : await this.getAccessToken(creds, true, token);

    if (!nextToken) {
      return { ok: false, errorCode: 'TOKEN_ERROR' };
    }

    return this.postSubscribeMessage(creds, nextToken, openId, payload);
  }

  private async getAccessToken(
    creds: ReturnType<WechatSubscribeNotifier['getCredentials']>,
    forceRefresh = false,
    staleToken?: string,
  ): Promise<string | null> {
    const nowMs = Date.now();
    const cacheKey = this.getTokenCacheKey(creds.appId);

    if (!forceRefresh) {
      if (
        this.memoryToken &&
        this.memoryToken.appId === creds.appId &&
        this.memoryToken.token.expiresAtMs > nowMs
      ) {
        return this.memoryToken.token.accessToken;
      }

      const cached = await this.redisService.getJson<CachedToken>(cacheKey);
      if (cached && cached.accessToken && cached.expiresAtMs > nowMs) {
        this.memoryToken = { appId: creds.appId, token: cached };
        return cached.accessToken;
      }
    }

    // 进程内按 appId 隔离 singleflight，防止高并发 miss 重复调用微信接口
    const existingPromise = this.inflightTokenPromises.get(cacheKey);
    if (existingPromise) {
      return existingPromise;
    }

    const refreshPromise = (async () => {
      const lockKey = `${cacheKey}:lock`;
      const lockToken = `${Date.now()}-${Math.random()}`;
      const acquired = await this.redisService.acquireLock(
        lockKey,
        lockToken,
        TOKEN_LOCK_TTL_SECONDS,
      );

      try {
        // 拿到锁后二次检查 Redis（包括 forceRefresh 下若其他实例已换新 token 也直接复用）
        const doubleCheck = await this.redisService.getJson<CachedToken>(cacheKey);
        if (
          doubleCheck &&
          doubleCheck.accessToken &&
          doubleCheck.expiresAtMs > Date.now() &&
          (!forceRefresh || (staleToken !== undefined && doubleCheck.accessToken !== staleToken))
        ) {
          this.memoryToken = { appId: creds.appId, token: doubleCheck };
          return doubleCheck.accessToken;
        }

        if (!acquired) {
          return null;
        }

        const res = await fetch(`${creds.apiUrl}/cgi-bin/stable_token`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            grant_type: 'client_credential',
            appid: creds.appId,
            secret: creds.appSecret,
            force_refresh: false,
          }),
          signal: AbortSignal.timeout(creds.timeoutMs),
        });

        if (!res.ok) {
          this.logger.warn(`微信 stable_token HTTP ${res.status}`);
          return null;
        }

        const data = (await res.json()) as WechatStableTokenResponse;
        if (!data.access_token || (data.errcode && data.errcode !== 0)) {
          this.logger.warn(
            `微信 stable_token 失败 errcode=${data.errcode ?? 'UNKNOWN'} errmsg=${data.errmsg ?? ''}`,
          );
          return null;
        }

        const rawExpiresIn = Number(data.expires_in ?? 300);
        const ttlSeconds = Math.max(
          TOKEN_MIN_TTL_SECONDS,
          (Number.isFinite(rawExpiresIn) ? rawExpiresIn : 300) - TOKEN_REFRESH_BUFFER_SECONDS,
        );
        const cachedValue: CachedToken = {
          accessToken: data.access_token,
          expiresAtMs: Date.now() + ttlSeconds * 1000,
        };

        this.memoryToken = { appId: creds.appId, token: cachedValue };
        await this.redisService.setJson(cacheKey, cachedValue, ttlSeconds);
        return cachedValue.accessToken;
      } catch (error) {
        const message = sanitizeErrorSummary(error);
        this.logger.warn(`微信 stable_token 异常: ${message}`);
        return null;
      } finally {
        if (acquired) {
          await this.redisService.releaseLock(lockKey, lockToken);
        }
      }
    })();

    this.inflightTokenPromises.set(cacheKey, refreshPromise);
    try {
      return await refreshPromise;
    } finally {
      this.inflightTokenPromises.delete(cacheKey);
    }
  }

  private async postSubscribeMessage(
    creds: ReturnType<WechatSubscribeNotifier['getCredentials']>,
    accessToken: string,
    openId: string,
    payload: PriceAlertNotification,
  ): Promise<NotifyResult> {
    const fieldProduct = this.configService.get<string>('WECHAT_SUBSCRIBE_FIELD_PRODUCT', 'thing1');
    const fieldCurrent = this.configService.get<string>(
      'WECHAT_SUBSCRIBE_FIELD_CURRENT',
      'amount2',
    );
    const fieldTarget = this.configService.get<string>('WECHAT_SUBSCRIBE_FIELD_TARGET', 'amount3');
    const fieldReason = this.configService.get<string>('WECHAT_SUBSCRIBE_FIELD_REASON', 'thing4');
    const fieldTime = this.configService.get<string>('WECHAT_SUBSCRIBE_FIELD_TIME', 'time5');

    const page = creds.pageTemplate.replace('{productId}', encodeURIComponent(payload.productId));
    const url = `${creds.apiUrl}/cgi-bin/message/subscribe/send?access_token=${encodeURIComponent(accessToken)}`;

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          touser: openId,
          template_id: creds.templateId,
          page,
          miniprogram_state: creds.miniprogramState,
          data: {
            [fieldProduct]: { value: formatWechatThing(payload.productName) },
            [fieldCurrent]: { value: formatWechatAmount(payload.currentCnyPriceCents) },
            [fieldTarget]: { value: formatWechatAmount(payload.targetCnyPriceCents) },
            [fieldReason]: { value: formatWechatThing(formatReasonLabel(payload.reason)) },
            [fieldTime]: { value: formatWechatTime(payload.occurredAt) },
          },
        }),
        signal: AbortSignal.timeout(creds.timeoutMs),
      });

      if (!res.ok) {
        this.logger.warn(
          `微信订阅消息 HTTP ${res.status} dedupeKey=${payload.dedupeKey} openId=${maskOpenId(openId)}`,
        );
        return { ok: false, errorCode: `HTTP_${res.status}` };
      }

      const data = (await res.json()) as WechatSubscribeSendResponse;
      if (data.errcode && data.errcode !== 0) {
        const errorCode = String(data.errcode);
        this.logger.warn(
          `微信订阅消息返回错误 errcode=${errorCode} errmsg=${data.errmsg ?? ''} dedupeKey=${payload.dedupeKey} openId=${maskOpenId(openId)}`,
        );
        return { ok: false, errorCode };
      }

      return {
        ok: true,
        messageId: data.msgid !== undefined ? String(data.msgid) : `wx:${payload.dedupeKey}`,
      };
    } catch (error) {
      const message = sanitizeErrorSummary(error);
      this.logger.warn(
        `微信订阅消息请求异常 dedupeKey=${payload.dedupeKey} openId=${maskOpenId(openId)}: ${message}`,
      );
      return { ok: false, errorCode: 'NETWORK_ERROR' };
    }
  }
}
