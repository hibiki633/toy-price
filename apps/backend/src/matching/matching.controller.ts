import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AdminTokenGuard } from '../common/admin-token.guard';
import { ClassifyOffersDto } from './dto/classify-offers.dto';
import { DiscoverOffersDto } from './dto/discover-offers.dto';
import type { ClassifyReport } from './matching.types';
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
    });
  }

  @Post('classify')
  @ApiOperation({ summary: '对传入的标准化报价列表执行自动归类' })
  async classify(@Body() dto: ClassifyOffersDto): Promise<ClassifyReport> {
    return this.offerClassifyService.classifyOffers(dto.offers, {
      dryRun: dto.dryRun !== false,
      allowRebind: dto.allowRebind === true,
      writeSnapshots: dto.writeSnapshots !== false,
    });
  }

  @Post('cache/invalidate')
  @ApiOperation({ summary: '失效标准商品信号缓存' })
  invalidateCache(): { invalidated: true } {
    this.offerClassifyService.invalidateProductCache();
    return { invalidated: true };
  }
}
