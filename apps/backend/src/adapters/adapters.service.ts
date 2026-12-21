import { Injectable } from '@nestjs/common';
import { PlatformCode } from '@toy-price/api-types';
import { MockAdapter } from './mock.adapter';
import { PddAdapter } from './pdd.adapter';
import type { NormalizedOffer, PlatformAdapter } from './platform-adapter.interface';
import { TaobaoAdapter } from './taobao.adapter';

/** 跨平台适配器注册与调度服务 */
@Injectable()
export class AdaptersService {
  private readonly adapters: Map<PlatformCode, PlatformAdapter>;

  constructor(
    private readonly taobaoAdapter: TaobaoAdapter,
    private readonly pddAdapter: PddAdapter,
    private readonly mockAdapter: MockAdapter,
  ) {
    this.adapters = new Map<PlatformCode, PlatformAdapter>([
      [PlatformCode.TAOBAO, this.taobaoAdapter],
      [PlatformCode.PINDUODUO, this.pddAdapter],
    ]);
  }

  /** 获取平台适配器状态列表（用于管理/健康检查） */
  getStatus(): Array<{ platform: PlatformCode; configured: boolean }> {
    return Array.from(this.adapters.entries()).map(([platform, adapter]) => ({
      platform,
      configured: adapter.isConfigured,
    }));
  }

  /** 并行检索已配置平台（均未配置时可按需回退 MockAdapter） */
  async searchAll(keyword: string, limitPerPlatform = 5): Promise<NormalizedOffer[]> {
    const activeAdapters = Array.from(this.adapters.values()).filter((a) => a.isConfigured);
    if (activeAdapters.length === 0) {
      return this.mockAdapter.searchByKeyword(keyword, limitPerPlatform);
    }

    const results = await Promise.all(
      activeAdapters.map((adapter) => adapter.searchByKeyword(keyword, limitPerPlatform)),
    );
    return results.flat();
  }
}
