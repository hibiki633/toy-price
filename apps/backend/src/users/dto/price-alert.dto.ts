import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsNotEmpty, IsString, Max, Min } from 'class-validator';

export class CreatePriceAlertDto {
  @ApiProperty({ description: '目标玩具商品 SPU ID' })
  @IsString()
  @IsNotEmpty()
  productId: string;

  @ApiProperty({
    description: '期望目标价格（人民币分）',
    minimum: 1,
    maximum: 2_147_483_647,
  })
  @IsInt()
  @Min(1)
  @Max(2_147_483_647)
  targetCnyPriceCents: number;
}
