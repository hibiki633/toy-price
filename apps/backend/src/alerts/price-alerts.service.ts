import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sanitizeErrorSummary } from '../common/error-sanitize.util';
import { PrismaService } from '../prisma/prisma.service';
import {
  PRICE_ALERT_NOTIFIER,
  type PriceAlertNotification,
  type PriceAlertNotifier,
  type PriceAlertReason,
} from './price-alert-notifier.interface';

const DEFAULT_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const DEFAULT_HARD_MIN_INTERVAL_MS = 60 * 60 * 1000;
const DEFAULT_DROP_BYPASS_RATIO = 0.1;
const DEFAULT_PER_USER_MAX = 1;
const DEFAULT_NOTIFY_TIMEOUT_MS = 8000;
const PERMANENT_ERROR_CODES = new Set(['43101', '40037', '47003', 'MISSING_OPEN_ID']);

export interface PriceAlertDecisionConfig {
  cooldownMs: number;
  hardMinIntervalMs: number;
  dropBypassRatio: number;
}

export interface PriceAlertDecisionInput {
  enabled: boolean;
  targetCnyPriceCents: number;
  currentLowestInStockCnyCents: number | null;
  lastNotifiedAt: Date | null;
  /** 上次通知时的基准价（单位：分，用于大幅降价穿透冷却判定） */
  lastNotifiedPriceCents?: number | null;
  now: Date;
}

export interface PriceAlertDecision {
  notify: boolean;
  reason: PriceAlertReason | string;
  dropPercentFromBase?: number;
}

export interface AlertEvaluationSummary {
  evaluated: number;
  matched: number;
  notified: number;
  skippedByCooldown: number;
  skippedByUserCap: number;
  skippedByRace: number;
  notifyFailed: number;
  permanentFailed: number;
}

/**
 * 纯函数：判定单个降价提醒是否应当触发通知
 */
export function decidePriceAlert(
  input: PriceAlertDecisionInput,
  config: Partial<PriceAlertDecisionConfig> = {},
): PriceAlertDecision {
  const cooldownMs = config.cooldownMs ?? DEFAULT_COOLDOWN_MS;
  const hardMinIntervalMs = config.hardMinIntervalMs ?? DEFAULT_HARD_MIN_INTERVAL_MS;
  const dropBypassRatio = config.dropBypassRatio ?? DEFAULT_DROP_BYPASS_RATIO;

  if (!input.enabled) {
    return { notify: false, reason: 'disabled' };
  }

  if (!Number.isFinite(input.targetCnyPriceCents) || input.targetCnyPriceCents <= 0) {
    return { notify: false, reason: 'invalid_target' };
  }

  if (
    input.currentLowestInStockCnyCents === null ||
    !Number.isFinite(input.currentLowestInStockCnyCents) ||
    input.currentLowestInStockCnyCents <= 0
  ) {
    return { notify: false, reason: 'no_in_stock_offer' };
  }

  if (input.currentLowestInStockCnyCents > input.targetCnyPriceCents) {
    return { notify: false, reason: 'above_target' };
  }

  if (input.lastNotifiedAt === null) {
    return { notify: true, reason: 'first_hit' };
  }

  const elapsedMs = input.now.getTime() - input.lastNotifiedAt.getTime();
  if (elapsedMs >= cooldownMs) {
    return { notify: true, reason: 'cooldown_passed' };
  }

  if (elapsedMs < hardMinIntervalMs) {
    return { notify: false, reason: 'hard_min_interval' };
  }

  const basePrice = input.lastNotifiedPriceCents;
  if (
    basePrice !== null &&
    basePrice !== undefined &&
    Number.isFinite(basePrice) &&
    basePrice > 0
  ) {
    // 使用整数万分比（bps）计算穿透阈值，避免浮点误差
    const dropRatioBps = Math.round(dropBypassRatio * 10_000);
    const bypassThreshold = basePrice - Math.ceil((basePrice * dropRatioBps) / 10_000);
    if (input.currentLowestInStockCnyCents <= bypassThreshold) {
      const dropPercentFromBase =
        Math.round(((basePrice - input.currentLowestInStockCnyCents) / basePrice) * 1000) / 10;
      return { notify: true, reason: 'big_drop', dropPercentFromBase };
    }
    return { notify: false, reason: 'not_lower_than_bypass' };
  }

  return { notify: false, reason: 'cooldown' };
}

/**
 * 降价提醒评估与分发服务
 * - 读取当前有货最低价聚合
 * - 通过 CAS 乐观锁 updateMany 抢占 lastNotifiedAt（多实例并发安全）
 * - 先抢占后发送，发送失败不回滚 lastNotifiedAt 避免无限刷屏
 */
@Injectable()
export class PriceAlertsService {
  private readonly logger = new Logger(PriceAlertsService.name);

  constructor(
    private readonly configService: ConfigService,
    private readonly prisma: PrismaService,
    @Inject(PRICE_ALERT_NOTIFIER) private readonly notifier: PriceAlertNotifier,
  ) {}

  private getConfig(): PriceAlertDecisionConfig & { perUserPerRunMax: number } {
    const readPositiveNumber = (key: string, fallback: number): number => {
      const raw = this.configService.get<string | number>(key);
      if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
        return fallback;
      }
      const val = Number(raw);
      return Number.isFinite(val) && val >= 0 ? val : fallback;
    };

    const rawDropRatio = this.configService.get<string | number>('PRICE_ALERT_DROP_BYPASS_RATIO');
    const dropRatioRaw =
      rawDropRatio === undefined ||
      rawDropRatio === null ||
      (typeof rawDropRatio === 'string' && rawDropRatio.trim() === '')
        ? DEFAULT_DROP_BYPASS_RATIO
        : Number(rawDropRatio);

    return {
      cooldownMs: readPositiveNumber('PRICE_ALERT_COOLDOWN_MS', DEFAULT_COOLDOWN_MS),
      hardMinIntervalMs: readPositiveNumber(
        'PRICE_ALERT_HARD_MIN_INTERVAL_MS',
        DEFAULT_HARD_MIN_INTERVAL_MS,
      ),
      dropBypassRatio:
        Number.isFinite(dropRatioRaw) && dropRatioRaw > 0 && dropRatioRaw < 1
          ? dropRatioRaw
          : DEFAULT_DROP_BYPASS_RATIO,
      perUserPerRunMax: Math.floor(
        readPositiveNumber('PRICE_ALERT_PER_USER_MAX', DEFAULT_PER_USER_MAX),
      ),
    };
  }

  async evaluateAndNotify(runId: string, now: Date = new Date()): Promise<AlertEvaluationSummary> {
    const config = this.getConfig();
    const summary: AlertEvaluationSummary = {
      evaluated: 0,
      matched: 0,
      notified: 0,
      skippedByCooldown: 0,
      skippedByUserCap: 0,
      skippedByRace: 0,
      notifyFailed: 0,
      permanentFailed: 0,
    };

    const alerts = await this.prisma.priceAlert.findMany({
      where: { enabled: true },
      include: {
        user: {
          select: {
            openId: true,
          },
        },
        product: {
          select: {
            id: true,
            name: true,
            listings: {
              where: { inStock: true },
              orderBy: { cnyPriceCents: 'asc' },
              take: 1,
              select: { cnyPriceCents: true },
            },
          },
        },
      },
    });

    interface Candidate {
      alertId: string;
      userId: string;
      recipientOpenId?: string;
      productId: string;
      productName: string;
      targetCnyPriceCents: number;
      currentLowest: number;
      lastNotifiedAt: Date | null;
      lastNotifiedPriceCents: number | null;
      reason: PriceAlertReason;
      discountRatio: number;
      dropPercentFromBase?: number;
    }

    const candidates: Candidate[] = [];
    for (const alert of alerts) {
      summary.evaluated += 1;
      const lowestListing = alert.product.listings[0];
      const currentLowest = lowestListing?.cnyPriceCents ?? null;
      const lastNotifiedPriceCents = alert.lastNotifiedPriceCents ?? null;

      const decision = decidePriceAlert(
        {
          enabled: alert.enabled,
          targetCnyPriceCents: alert.targetCnyPriceCents,
          currentLowestInStockCnyCents: currentLowest,
          lastNotifiedAt: alert.lastNotifiedAt,
          lastNotifiedPriceCents,
          now,
        },
        config,
      );

      if (!decision.notify) {
        if (
          decision.reason === 'cooldown' ||
          decision.reason === 'hard_min_interval' ||
          decision.reason === 'not_lower_than_bypass'
        ) {
          summary.skippedByCooldown += 1;
        }
        continue;
      }

      if (currentLowest === null) continue;
      summary.matched += 1;
      candidates.push({
        alertId: alert.id,
        userId: alert.userId,
        ...(alert.user?.openId ? { recipientOpenId: alert.user.openId } : {}),
        productId: alert.productId,
        productName: alert.product.name,
        targetCnyPriceCents: alert.targetCnyPriceCents,
        currentLowest,
        lastNotifiedAt: alert.lastNotifiedAt,
        lastNotifiedPriceCents,
        reason: decision.reason as PriceAlertReason,
        discountRatio: (alert.targetCnyPriceCents - currentLowest) / alert.targetCnyPriceCents,
        ...(decision.dropPercentFromBase !== undefined
          ? { dropPercentFromBase: decision.dropPercentFromBase }
          : {}),
      });
    }

    // 单用户单轮按低于目标价的折扣力度降序，最多发送 perUserPerRunMax 条
    candidates.sort((a, b) => b.discountRatio - a.discountRatio);
    const userSentCount = new Map<string, number>();

    for (const candidate of candidates) {
      const sentForUser = userSentCount.get(candidate.userId) ?? 0;
      if (sentForUser >= config.perUserPerRunMax) {
        summary.skippedByUserCap += 1;
        continue;
      }

      // CAS 乐观锁抢占：同时校验 lastNotifiedAt 与 lastNotifiedPriceCents，原子写入新基准价
      const claimed = await this.prisma.priceAlert.updateMany({
        where: {
          id: candidate.alertId,
          enabled: true,
          lastNotifiedAt: candidate.lastNotifiedAt,
          lastNotifiedPriceCents: candidate.lastNotifiedPriceCents,
        },
        data: {
          lastNotifiedAt: now,
          lastNotifiedPriceCents: candidate.currentLowest,
        },
      });

      if (claimed.count !== 1) {
        summary.skippedByRace += 1;
        continue;
      }

      const payload: PriceAlertNotification = {
        alertId: candidate.alertId,
        userId: candidate.userId,
        ...(candidate.recipientOpenId ? { recipientOpenId: candidate.recipientOpenId } : {}),
        productId: candidate.productId,
        productName: candidate.productName,
        currentCnyPriceCents: candidate.currentLowest,
        targetCnyPriceCents: candidate.targetCnyPriceCents,
        ...(candidate.dropPercentFromBase !== undefined
          ? { dropPercentFromBase: candidate.dropPercentFromBase }
          : {}),
        reason: candidate.reason,
        dedupeKey: `${candidate.alertId}:${runId}`,
        occurredAt: now,
      };

      try {
        const result = await this.sendWithTimeout(payload);
        if (result.ok) {
          summary.notified += 1;
          userSentCount.set(candidate.userId, sentForUser + 1);
        } else {
          summary.notifyFailed += 1;
          if (result.errorCode && PERMANENT_ERROR_CODES.has(result.errorCode)) {
            summary.permanentFailed += 1;
          }
          // 仅在 43101（明确未送达/用户未订阅）时 CAS 回滚冷却与基准价，避免污染 big_drop 基准且不消耗本轮配额
          if (result.errorCode === '43101') {
            await this.prisma.priceAlert.updateMany({
              where: {
                id: candidate.alertId,
                lastNotifiedAt: now,
                lastNotifiedPriceCents: candidate.currentLowest,
              },
              data: {
                lastNotifiedAt: candidate.lastNotifiedAt,
                lastNotifiedPriceCents: candidate.lastNotifiedPriceCents,
              },
            });
          } else {
            userSentCount.set(candidate.userId, sentForUser + 1);
          }
          this.logger.warn(
            `降价提醒发送失败 dedupeKey=${payload.dedupeKey} errorCode=${result.errorCode ?? 'UNKNOWN'}`,
          );
        }
      } catch (error) {
        summary.notifyFailed += 1;
        userSentCount.set(candidate.userId, sentForUser + 1);
        const message = sanitizeErrorSummary(error);
        this.logger.warn(`降价提醒发送异常 dedupeKey=${payload.dedupeKey}: ${message}`);
      }
    }

    return summary;
  }

  private async sendWithTimeout(payload: PriceAlertNotification) {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        this.notifier.send(payload),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('notify timeout')), DEFAULT_NOTIFY_TIMEOUT_MS);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
