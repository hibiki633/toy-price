import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Param,
  Post,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { PriceAlertDto, ProductSummaryDto } from '@toy-price/api-types';
import { CreatePriceAlertDto } from './dto/price-alert.dto';
import { UsersService } from './users.service';

@ApiTags('users')
@ApiHeader({
  name: 'x-user-id',
  required: true,
  description: '开发态用户 ID（后续替换为微信登录 JWT）',
})
@Controller('me')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  private requireUserId(userId?: string): string {
    const trimmed = userId?.trim();
    if (!trimmed) {
      throw new UnauthorizedException('Missing x-user-id header');
    }
    return trimmed;
  }

  @Get('favorites')
  @ApiOperation({ summary: '获取我的收藏列表' })
  listFavorites(@Headers('x-user-id') userId?: string): Promise<ProductSummaryDto[]> {
    return this.usersService.listFavorites(this.requireUserId(userId));
  }

  @Post('favorites/:productId')
  @ApiOperation({ summary: '收藏商品' })
  addFavorite(
    @Headers('x-user-id') userId: string | undefined,
    @Param('productId') productId: string,
  ): Promise<{ favorited: true }> {
    return this.usersService.addFavorite(this.requireUserId(userId), productId);
  }

  @Delete('favorites/:productId')
  @ApiOperation({ summary: '取消收藏' })
  removeFavorite(
    @Headers('x-user-id') userId: string | undefined,
    @Param('productId') productId: string,
  ): Promise<{ favorited: false }> {
    return this.usersService.removeFavorite(this.requireUserId(userId), productId);
  }

  @Get('price-alerts')
  @ApiOperation({ summary: '获取我的降价提醒列表' })
  listPriceAlerts(@Headers('x-user-id') userId?: string): Promise<PriceAlertDto[]> {
    return this.usersService.listPriceAlerts(this.requireUserId(userId));
  }

  @Post('price-alerts')
  @ApiOperation({ summary: '创建或更新降价提醒' })
  upsertPriceAlert(
    @Headers('x-user-id') userId: string | undefined,
    @Body() dto: CreatePriceAlertDto,
  ): Promise<PriceAlertDto> {
    return this.usersService.upsertPriceAlert(this.requireUserId(userId), dto);
  }

  @Delete('price-alerts/:id')
  @ApiOperation({ summary: '删除降价提醒' })
  deletePriceAlert(
    @Headers('x-user-id') userId: string | undefined,
    @Param('id') id: string,
  ): Promise<{ deleted: true }> {
    return this.usersService.deletePriceAlert(this.requireUserId(userId), id);
  }
}
