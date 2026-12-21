import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsString, Min } from 'class-validator';

export class CreatePriceAlertDto {
  @ApiProperty({ description: '目标玩具商品 SPU ID' })
  @IsString()
  productId: string;

  @ApiProperty({ description: '期望目标价格（人民币分）', minimum: 1 })
  @IsInt()
  @Min(1)
  targetCnyPriceCents: number;
}
