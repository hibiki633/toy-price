import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { PriceAlertDto, ProductSummaryDto } from '@toy-price/api-types';
import { type AuthenticatedRequest, JwtAuthGuard } from '../auth/auth.guard';
import { CreatePriceAlertDto } from './dto/price-alert.dto';
import { UsersService } from './users.service';

@ApiTags('users')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('me')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  private requireUserId(req: AuthenticatedRequest): string {
    const userId = req.user?.userId;
    if (!userId) {
      throw new UnauthorizedException('Missing authenticated user');
    }
    return userId;
  }

  @Get('favorites')
  @ApiOperation({ summary: '获取我的收藏列表' })
  listFavorites(@Req() req: AuthenticatedRequest): Promise<ProductSummaryDto[]> {
    return this.usersService.listFavorites(this.requireUserId(req));
  }

  @Post('favorites/:productId')
  @ApiOperation({ summary: '收藏商品' })
  addFavorite(
    @Req() req: AuthenticatedRequest,
    @Param('productId') productId: string,
  ): Promise<{ favorited: true }> {
    return this.usersService.addFavorite(this.requireUserId(req), productId);
  }

  @Delete('favorites/:productId')
  @ApiOperation({ summary: '取消收藏' })
  removeFavorite(
    @Req() req: AuthenticatedRequest,
    @Param('productId') productId: string,
  ): Promise<{ favorited: false }> {
    return this.usersService.removeFavorite(this.requireUserId(req), productId);
  }

  @Get('price-alerts')
  @ApiOperation({ summary: '获取我的降价提醒列表' })
  listPriceAlerts(@Req() req: AuthenticatedRequest): Promise<PriceAlertDto[]> {
    return this.usersService.listPriceAlerts(this.requireUserId(req));
  }

  @Post('price-alerts')
  @ApiOperation({ summary: '创建或更新降价提醒' })
  upsertPriceAlert(
    @Req() req: AuthenticatedRequest,
    @Body() dto: CreatePriceAlertDto,
  ): Promise<PriceAlertDto> {
    return this.usersService.upsertPriceAlert(this.requireUserId(req), dto);
  }

  @Delete('price-alerts/:id')
  @ApiOperation({ summary: '删除降价提醒' })
  deletePriceAlert(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
  ): Promise<{ deleted: true }> {
    return this.usersService.deletePriceAlert(this.requireUserId(req), id);
  }
}
