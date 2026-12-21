import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PlatformCode } from '@toy-price/api-types';
import type { NormalizedOffer, PlatformAdapter } from './platform-adapter.interface';

/**
 * 淘宝适配器（预留对接淘宝联盟 / 大淘客 / 折淘客 API）
 * 配置 TAOBAO_APP_KEY 与 TAOBAO_APP_SECRET 后可启用真实调用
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

  async searchByKeyword(keyword: string, _limit = 10): Promise<NormalizedOffer[]> {
    if (!this.isConfigured) {
      this.logger.debug(`TaobaoAdapter 未配置凭据，跳过关键词检索: ${keyword}`);
      return [];
    }
    // TODO: 对接淘宝联盟 taobao.tbk.dg.material.optional 或聚合 API
    return [];
  }

  async fetchByExternalId(externalItemId: string): Promise<NormalizedOffer | null> {
    if (!this.isConfigured) {
      this.logger.debug(`TaobaoAdapter 未配置凭据，跳过商品查询: ${externalItemId}`);
      return null;
    }
    // TODO: 对接淘宝商品详情与淘口令生成 API
    return null;
  }
}
