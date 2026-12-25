import { Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type {
  OfferJumpDto,
  PaginatedResponse,
  ProductDetailDto,
  ProductSummaryDto,
} from '@toy-price/api-types';
import { type AuthenticatedRequest, OptionalJwtAuthGuard } from '../auth/auth.guard';
import { RateLimit, RateLimitGuard } from '../common/rate-limit.guard';
import { SearchProductsDto } from './dto/search-products.dto';
import { ProductsService } from './products.service';

@ApiTags('products')
@Controller('products')
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Get()
  @UseGuards(RateLimitGuard)
  @RateLimit({
    keyPrefix: 'products:read',
    windowMsEnvKey: 'RATE_LIMIT_READ_WINDOW_MS',
    defaultWindowMs: 60_000,
    maxEnvKey: 'RATE_LIMIT_READ_MAX',
    defaultMax: 120,
  })
  @ApiOperation({ summary: '搜索与筛选玩具商品列表' })
  search(@Query() query: SearchProductsDto): Promise<PaginatedResponse<ProductSummaryDto>> {
    return this.productsService.search(query);
  }

  @Get(':id')
  @UseGuards(RateLimitGuard, OptionalJwtAuthGuard)
  @RateLimit({
    keyPrefix: 'products:read',
    windowMsEnvKey: 'RATE_LIMIT_READ_WINDOW_MS',
    defaultWindowMs: 60_000,
    maxEnvKey: 'RATE_LIMIT_READ_MAX',
    defaultMax: 120,
  })
  @ApiOperation({ summary: '获取商品跨平台比价详情与历史价格走势' })
  getDetail(@Param('id') id: string, @Req() req: AuthenticatedRequest): Promise<ProductDetailDto> {
    return this.productsService.getDetail(id, req.user?.userId);
  }

  @Post('offers/:offerId/jump')
  @UseGuards(RateLimitGuard)
  @RateLimit({
    keyPrefix: 'products:offer-jump',
    windowMsEnvKey: 'RATE_LIMIT_JUMP_WINDOW_MS',
    defaultWindowMs: 60_000,
    maxEnvKey: 'RATE_LIMIT_JUMP_MAX',
    defaultMax: 20,
  })
  @ApiOperation({ summary: '按需生成报价跳转参数（拼多多小程序转链 / 淘宝淘口令生成与降级兜底）' })
  resolveOfferJump(@Param('offerId') offerId: string): Promise<OfferJumpDto> {
    return this.productsService.resolveOfferJump(offerId);
  }
}
