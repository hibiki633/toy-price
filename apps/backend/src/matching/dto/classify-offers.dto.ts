import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { CurrencyCode, ItemCondition, JumpType, PlatformCode } from '@toy-price/api-types';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import type { NormalizedOffer } from '../../adapters/platform-adapter.interface';

const MAX_INT32 = 2_147_483_647;

export class NormalizedOfferDto implements NormalizedOffer {
  @ApiProperty({ enum: PlatformCode, description: '电商平台编码' })
  @IsEnum(PlatformCode)
  platform: PlatformCode;

  @ApiProperty({ description: '外部平台商品唯一标识', maxLength: 128 })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  externalItemId: string;

  @ApiProperty({ description: '外部商品标题', maxLength: 300 })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  title: string;

  @ApiPropertyOptional({ description: '店铺名称', maxLength: 150 })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  shopName?: string;

  @ApiProperty({ enum: ItemCondition, description: '商品成色' })
  @IsEnum(ItemCondition)
  condition: ItemCondition;

  @ApiProperty({ enum: CurrencyCode, description: '币种' })
  @IsEnum(CurrencyCode)
  currency: CurrencyCode;

  @ApiProperty({
    description: '原币种报价金额（CNY 为分，JPY 为日元整数）',
    minimum: 0,
    maximum: MAX_INT32,
  })
  @IsInt()
  @Min(0)
  @Max(MAX_INT32)
  originalPriceAmount: number;

  @ApiProperty({ description: '是否有货' })
  @IsBoolean()
  inStock: boolean;

  @ApiProperty({ enum: JumpType, description: '跳转引导方式' })
  @IsEnum(JumpType)
  jumpType: JumpType;

  @ApiProperty({ description: '跳转目标载荷（链接/口令/小程序路径）', maxLength: 2048 })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(2048)
  jumpPayload: string;

  @ApiPropertyOptional({ description: '外部商品主图 URL', maxLength: 500 })
  @Transform(({ value }: { value: unknown }) => {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  imageUrl?: string;
}

export class ClassifyOffersDto {
  @ApiProperty({
    type: () => [NormalizedOfferDto],
    description: '待自动归类的标准化报价列表',
  })
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => NormalizedOfferDto)
  offers: NormalizedOfferDto[];

  @ApiPropertyOptional({
    description: '演练模式（默认 true，防止误调用直接写库）',
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean = true;

  @ApiPropertyOptional({
    description: '是否允许将已绑定报价改绑到其他商品',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  allowRebind?: boolean = false;

  @ApiPropertyOptional({
    description: '是否同步写入当日价格快照',
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  writeSnapshots?: boolean = true;

  @ApiPropertyOptional({
    description: '目标商品 ID（离线回放官方 LED 等特定商品时用于透传目标上下文）',
    maxLength: 64,
  })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsString()
  @MaxLength(64)
  targetProductId?: string;
}
