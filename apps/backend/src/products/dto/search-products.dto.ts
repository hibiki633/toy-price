import { ApiPropertyOptional } from '@nestjs/swagger';
import { PlatformCode, SortOrder, ToyCategory } from '@toy-price/api-types';
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from '@toy-price/shared';
import { Transform, Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

/** 将查询参数中的空/纯空白字符串视为 undefined，避免被隐式转换为 0 */
function parseOptionalQueryNumber({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') {
      return undefined;
    }
    return Number(trimmed);
  }
  return value;
}

export class SearchProductsDto {
  @ApiPropertyOptional({ description: '关键词（匹配名称/系列/型号/条码）', maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  keyword?: string;

  @ApiPropertyOptional({ enum: ToyCategory, description: '首发玩具品类' })
  @IsOptional()
  @IsEnum(ToyCategory)
  category?: ToyCategory;

  @ApiPropertyOptional({ description: '品牌 ID' })
  @IsOptional()
  @IsString()
  brandId?: string;

  @ApiPropertyOptional({ enum: PlatformCode, description: '按平台筛选' })
  @IsOptional()
  @IsEnum(PlatformCode)
  platform?: PlatformCode;

  @ApiPropertyOptional({ description: '最低价格（人民币分）' })
  @IsOptional()
  @Transform(parseOptionalQueryNumber)
  @IsInt()
  @Min(0)
  minPriceCents?: number;

  @ApiPropertyOptional({ description: '最高价格（人民币分）' })
  @IsOptional()
  @Transform(parseOptionalQueryNumber)
  @IsInt()
  @Min(0)
  maxPriceCents?: number;

  @ApiPropertyOptional({ enum: SortOrder, default: SortOrder.RELEVANCE })
  @IsOptional()
  @IsEnum(SortOrder)
  sort?: SortOrder = SortOrder.RELEVANCE;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: DEFAULT_PAGE_SIZE, maximum: MAX_PAGE_SIZE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  pageSize?: number = DEFAULT_PAGE_SIZE;
}
