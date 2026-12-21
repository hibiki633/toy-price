import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PlatformCode } from '@toy-price/api-types';
import type { NormalizedOffer, PlatformAdapter } from './platform-adapter.interface';

/**
 * 拼多多适配器（预留对接多多进宝官方 API）
 * 配置 PDD_CLIENT_ID 与 PDD_CLIENT_SECRET 后可启用真实调用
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

  async searchByKeyword(keyword: string, _limit = 10): Promise<NormalizedOffer[]> {
    if (!this.isConfigured) {
      this.logger.debug(`PddAdapter 未配置凭据，跳过关键词检索: ${keyword}`);
      return [];
    }
    // TODO: 对接多多进宝 pdd.ddk.goods.search
    return [];
  }

  async fetchByExternalId(externalItemId: string): Promise<NormalizedOffer | null> {
    if (!this.isConfigured) {
      this.logger.debug(`PddAdapter 未配置凭据，跳过商品查询: ${externalItemId}`);
      return null;
    }
    // TODO: 对接多多进宝 pdd.ddk.goods.detail & promotion.url.generate
    return null;
  }
}
