import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AdminTokenGuard } from '../common/admin-token.guard';
import { ImportProductsDto } from './dto/import-products.dto';
import { type ImportProductsResult, ProductsImportService } from './products-import.service';

@ApiTags('admin-products')
@ApiHeader({
  name: 'x-admin-token',
  required: false,
  description: '配置 SNAPSHOT_ADMIN_TOKEN 后必填',
})
@UseGuards(AdminTokenGuard)
@Controller('admin/products')
export class AdminProductsController {
  constructor(private readonly productsImportService: ProductsImportService) {}

  @Post('import')
  @ApiOperation({ summary: '批量导入标准商品库（支持 dryRun 演练与幂等 upsert）' })
  async importProducts(@Body() dto: ImportProductsDto): Promise<ImportProductsResult> {
    return this.productsImportService.importProducts(dto);
  }
}
