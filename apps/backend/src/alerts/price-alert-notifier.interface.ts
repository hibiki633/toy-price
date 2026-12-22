import { Injectable, Logger } from '@nestjs/common';

export type PriceAlertReason = 'first_hit' | 'cooldown_passed' | 'big_drop';

export interface PriceAlertNotification {
  alertId: string;
  userId: string;
  recipientOpenId?: string;
  productId: string;
  productName: string;
  currentCnyPriceCents: number;
  targetCnyPriceCents: number;
  dropPercentFromBase?: number;
  reason: PriceAlertReason;
  dedupeKey: string;
  occurredAt: Date;
}

export interface NotifyResult {
  ok: boolean;
  messageId?: string;
  errorCode?: string;
}

/** 降价提醒通知发送端口（预留微信订阅消息 / App 推送等渠道扩展） */
export interface PriceAlertNotifier {
  readonly channel: string;
  send(payload: PriceAlertNotification): Promise<NotifyResult>;
}

export const PRICE_ALERT_NOTIFIER = Symbol('PRICE_ALERT_NOTIFIER');

/** 默认日志通知器：本地开发与一期验证使用，后续可替换为微信订阅消息实现 */
@Injectable()
export class LogPriceAlertNotifier implements PriceAlertNotifier {
  readonly channel = 'log';
  private readonly logger = new Logger(LogPriceAlertNotifier.name);

  async send(payload: PriceAlertNotification): Promise<NotifyResult> {
    this.logger.log(
      `[降价提醒] dedupeKey=${payload.dedupeKey} user=${payload.userId} product="${payload.productName}" current=${payload.currentCnyPriceCents} target=${payload.targetCnyPriceCents} reason=${payload.reason}`,
    );
    return { ok: true, messageId: `log:${payload.dedupeKey}` };
  }
}
