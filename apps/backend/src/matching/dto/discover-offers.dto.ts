import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class PlatformLimitOverridesDto {
  @ApiPropertyOptional({
    description: '淘宝单次最大检索条数（0 表示本次跳过淘宝）',
    minimum: 0,
    maximum: 50,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(50)
  TAOBAO?: number;

  @ApiPropertyOptional({
    description: '拼多多单次最大检索条数（0 表示本次跳过拼多多）',
    minimum: 0,
    maximum: 50,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(50)
  PINDUODUO?: number;
}

export class DiscoverOffersDto {
  @ApiProperty({ description: '检索关键词', example: 'MG 自由高达 2.0', maxLength: 100 })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  keyword: string;

  @ApiPropertyOptional({
    description: '每个平台最大检索条数',
    default: 5,
    minimum: 1,
    maximum: 50,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limitPerPlatform?: number = 5;

  @ApiPropertyOptional({
    description: '按平台覆盖单次最大检索条数（0 表示跳过该平台）',
    type: PlatformLimitOverridesDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => PlatformLimitOverridesDto)
  limitByPlatform?: PlatformLimitOverridesDto;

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
}
