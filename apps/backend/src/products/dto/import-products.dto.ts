import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { CurrencyCode, ToyCategory } from '@toy-price/api-types';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  MaxLength,
  Min,
  Validate,
  ValidateNested,
  type ValidationArguments,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
} from 'class-validator';

function trimString(value: unknown): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

function trimOptionalString(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function isValidIsoDateString(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

@ValidatorConstraint({ name: 'isIsoCalendarDate', async: false })
class IsIsoCalendarDateConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return typeof value === 'string' && isValidIsoDateString(value);
  }

  defaultMessage(args: ValidationArguments): string {
    return `${args.property} 必须为有效的 YYYY-MM-DD 日期`;
  }
}

@ValidatorConstraint({ name: 'isValidAliases', async: false })
class IsValidAliasesConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (Array.isArray(value)) {
      return value.every((entry) => typeof entry === 'string');
    }
    return typeof value === 'object' && value !== null;
  }

  defaultMessage(args: ValidationArguments): string {
    return `${args.property} 必须为字符串数组或对象`;
  }
}

export class ImportProductItemDto {
  @ApiProperty({ description: '商品名称' })
  @Transform(({ value }: { value: unknown }) => trimString(value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name: string;

  @ApiProperty({ enum: ToyCategory, description: '商品品类' })
  @IsEnum(ToyCategory)
  category: ToyCategory;

  @ApiProperty({ description: '品牌英文/唯一名称（用于幂等匹配品牌）' })
  @Transform(({ value }: { value: unknown }) => trimString(value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  brandName: string;

  @ApiProperty({ description: '品牌中文名称' })
  @Transform(({ value }: { value: unknown }) => trimString(value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  brandNameZh: string;

  @ApiPropertyOptional({ description: '所属系列' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => trimOptionalString(value))
  @IsString()
  @MaxLength(100)
  series?: string;

  @ApiPropertyOptional({ description: '商品型号/机体编号' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => trimOptionalString(value))
  @IsString()
  @MaxLength(100)
  modelCode?: string;

  @ApiPropertyOptional({ description: 'EAN/JAN 条形码（优先用于幂等匹配）' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => trimOptionalString(value))
  @IsString()
  @MaxLength(64)
  barcode?: string;

  @ApiPropertyOptional({
    description: '别名列表（字符串数组）或结构化别名对象',
    oneOf: [{ type: 'array', items: { type: 'string' } }, { type: 'object' }],
  })
  @IsOptional()
  @Validate(IsValidAliasesConstraint)
  aliases?: string[] | Record<string, unknown>;

  @ApiProperty({ description: '封面图 URL' })
  @Transform(({ value }: { value: unknown }) => trimString(value))
  @IsString()
  @IsNotEmpty()
  @IsUrl({ require_protocol: true, protocols: ['http', 'https'] })
  @MaxLength(500)
  coverUrl: string;

  @ApiPropertyOptional({ description: '发售日期（YYYY-MM-DD）', example: '2024-05-25' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => trimOptionalString(value))
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'releaseDate 必须符合 YYYY-MM-DD 格式' })
  @Validate(IsIsoCalendarDateConstraint)
  releaseDate?: string;

  @ApiPropertyOptional({ enum: CurrencyCode, description: '官方发售价币种' })
  @IsOptional()
  @IsEnum(CurrencyCode)
  officialCurrency?: CurrencyCode;

  @ApiPropertyOptional({
    description: '官方发售价原币种金额（CNY 为分，JPY 为日元整数）',
    minimum: 0,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  officialOriginalAmount?: number;

  @ApiPropertyOptional({
    description:
      '官方发售价（人民币分，未提供时可按 officialCurrency + officialOriginalAmount 自动折算）',
    minimum: 0,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  officialPriceCents?: number;
}

export class ImportProductsDto {
  @ApiProperty({
    type: () => [ImportProductItemDto],
    description: '待导入的标准商品列表（单批 1-200 条）',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => ImportProductItemDto)
  items: ImportProductItemDto[];

  @ApiPropertyOptional({
    description: '演练模式（默认 true，仅模拟统计不写库）',
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean = true;
}
