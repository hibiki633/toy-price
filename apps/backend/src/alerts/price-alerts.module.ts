import { Module } from '@nestjs/common';
import { LogPriceAlertNotifier, PRICE_ALERT_NOTIFIER } from './price-alert-notifier.interface';
import { PriceAlertsService } from './price-alerts.service';
import { WechatSubscribeNotifier } from './wechat-subscribe.notifier';

@Module({
  providers: [
    LogPriceAlertNotifier,
    WechatSubscribeNotifier,
    {
      provide: PRICE_ALERT_NOTIFIER,
      useExisting: WechatSubscribeNotifier,
    },
    PriceAlertsService,
  ],
  exports: [PriceAlertsService],
})
export class PriceAlertsModule {}
