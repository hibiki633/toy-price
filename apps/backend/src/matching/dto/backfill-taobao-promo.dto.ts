import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class BackfillTaobaoPromoDto {
  @ApiPropertyOptional({
    description: '仅盘点受污染的淘宝报价与商品清单，不发起任何外部平台检索请求',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  auditOnly?: boolean = false;

  @ApiPropertyOptional({
    description: '演练模式（默认 true，防止误调用直接写库）',
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean = true;

  @ApiPropertyOptional({
    description: '单次最多处理的受影响商品数（1..30）',
    default: 10,
    minimum: 1,
    maximum: 30,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(30)
  maxProducts?: number = 10;

  @ApiPropertyOptional({
    description: '分页偏移量（0..1000），用于分批回填受影响商品',
    default: 0,
    minimum: 0,
    maximum: 1000,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1000)
  offset?: number = 0;

  @ApiPropertyOptional({
    description: '每个商品调用淘宝联盟检索的最大条数（1..30）',
    default: 15,
    minimum: 1,
    maximum: 30,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(30)
  taobaoLimit?: number = 15;

  @ApiPropertyOptional({
    description: '是否同步写入当日价格快照（默认 false，聚焦修复跳转链接）',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  writeSnapshots?: boolean = false;

  @ApiPropertyOptional({
    description: '可选限定处理的标准商品 ID 白名单',
    type: [String],
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    Array.isArray(value)
      ? value.map((item) => (typeof item === 'string' ? item.trim() : item))
      : value,
  )
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(64, { each: true })
  productIds?: string[];
}
