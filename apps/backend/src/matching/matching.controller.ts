import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AdminTokenGuard } from '../common/admin-token.guard';
import { BackfillTaobaoPromoDto } from './dto/backfill-taobao-promo.dto';
import { ClassifyOffersDto } from './dto/classify-offers.dto';
import { DiscoverOffersDto } from './dto/discover-offers.dto';
import type { BackfillTaobaoPromoReport, ClassifyReport } from './matching.types';
import { OfferClassifyService } from './offer-classify.service';

@ApiTags('matching')
@ApiHeader({
  name: 'x-admin-token',
  required: false,
  description: '配置 SNAPSHOT_ADMIN_TOKEN 后必填',
})
@UseGuards(AdminTokenGuard)
@Controller('matching')
export class MatchingController {
  constructor(private readonly offerClassifyService: OfferClassifyService) {}

  @Post('discover')
  @ApiOperation({ summary: '按关键词检索外部平台报价并自动归类' })
  async discover(@Body() dto: DiscoverOffersDto): Promise<ClassifyReport> {
    return this.offerClassifyService.discoverAndClassify(dto.keyword, dto.limitPerPlatform ?? 5, {
      dryRun: dto.dryRun !== false,
      allowRebind: dto.allowRebind === true,
      writeSnapshots: dto.writeSnapshots !== false,
      ...(dto.limitByPlatform ? { limitByPlatform: dto.limitByPlatform } : {}),
      ...(dto.targetProductId !== undefined ? { targetProductId: dto.targetProductId } : {}),
      ...(dto.targetValidPerPlatform !== undefined
        ? { targetValidPerPlatform: dto.targetValidPerPlatform }
        : {}),
      ...(dto.maxPages !== undefined ? { maxPages: dto.maxPages } : {}),
      ...(dto.emptyPageStop !== undefined ? { emptyPageStop: dto.emptyPageStop } : {}),
      ...(dto.maxRawPerPlatform !== undefined ? { maxRawPerPlatform: dto.maxRawPerPlatform } : {}),
      ...(dto.pageDelayMs !== undefined ? { pageDelayMs: dto.pageDelayMs } : {}),
      ...(dto.topUpExisting !== undefined ? { topUpExisting: dto.topUpExisting } : {}),
    });
  }

  @Post('classify')
  @ApiOperation({ summary: '对传入的标准化报价列表执行自动归类' })
  async classify(@Body() dto: ClassifyOffersDto): Promise<ClassifyReport> {
    return this.offerClassifyService.classifyOffers(dto.offers, {
      dryRun: dto.dryRun !== false,
      allowRebind: dto.allowRebind === true,
      writeSnapshots: dto.writeSnapshots !== false,
      ...(dto.targetProductId ? { targetProductId: dto.targetProductId } : {}),
    });
  }

  @Post('backfill-taobao-promo')
  @ApiOperation({ summary: '盘点并定向回填淘宝非推广链接报价' })
  async backfillTaobaoPromo(
    @Body() dto: BackfillTaobaoPromoDto,
  ): Promise<BackfillTaobaoPromoReport> {
    return this.offerClassifyService.backfillTaobaoPromo({
      auditOnly: dto.auditOnly === true,
      dryRun: dto.dryRun !== false,
      maxProducts: dto.maxProducts ?? 10,
      offset: dto.offset ?? 0,
      taobaoLimit: dto.taobaoLimit ?? 15,
      writeSnapshots: dto.writeSnapshots === true,
      ...(dto.productIds !== undefined ? { productIds: dto.productIds } : {}),
    });
  }

  @Post('cache/invalidate')
  @ApiOperation({ summary: '失效标准商品信号缓存' })
  invalidateCache(): { invalidated: true } {
    this.offerClassifyService.invalidateProductCache();
    return { invalidated: true };
  }
}
