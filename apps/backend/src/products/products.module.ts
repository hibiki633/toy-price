import { Module } from '@nestjs/common';
import { AdminTokenGuard } from '../common/admin-token.guard';
import { FxModule } from '../fx/fx.module';
import { MatchingModule } from '../matching/matching.module';
import { AdminProductsController } from './admin-products.controller';
import { ProductsImportService } from './products-import.service';
import { ProductsController } from './products.controller';
import { ProductsService } from './products.service';

@Module({
  imports: [FxModule, MatchingModule],
  controllers: [ProductsController, AdminProductsController],
  providers: [ProductsService, ProductsImportService, AdminTokenGuard],
  exports: [ProductsService, ProductsImportService],
})
export class ProductsModule {}
