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
  ValidateIf,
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

  @ApiPropertyOptional({
    description: '目标商品 ID（传入 targetValidPerPlatform 时必填，避免将跨商品命中计入有效条数）',
    maxLength: 64,
  })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @ValidateIf(
    (dto: DiscoverOffersDto) =>
      dto.targetValidPerPlatform !== undefined || dto.targetProductId !== undefined,
  )
  @IsString()
  @IsNotEmpty({ message: '指定 targetValidPerPlatform 时必须提供非空 targetProductId' })
  @MaxLength(64)
  targetProductId?: string;

  @ApiPropertyOptional({
    description: '每平台目标有效命中条数（启用按平台动态分页早停，1..50）',
    minimum: 1,
    maximum: 50,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  targetValidPerPlatform?: number;

  @ApiPropertyOptional({
    description: '每平台最大翻页数（启用动态分页时生效，默认 3，范围 1..5）',
    default: 3,
    minimum: 1,
    maximum: 5,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  maxPages?: number;

  @ApiPropertyOptional({
    description: '连续无新增目标有效命中的早停页数阈值（默认 1，范围 1..3）',
    default: 1,
    minimum: 1,
    maximum: 3,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3)
  emptyPageStop?: number;

  @ApiPropertyOptional({
    description: '单平台累计上游原始条目上限（默认 maxPages * 单页条数，范围 1..200）',
    minimum: 1,
    maximum: 200,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  maxRawPerPlatform?: number;

  @ApiPropertyOptional({
    description: '同平台翻页间隔毫秒数（默认 1000，范围 0..10000；PDD 内部仍保持 500ms 下限）',
    default: 1000,
    minimum: 0,
    maximum: 10000,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10000)
  pageDelayMs?: number;

  @ApiPropertyOptional({
    description: '是否按库内现有在售目标报价补齐差额（默认 false）',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  topUpExisting?: boolean;
}
