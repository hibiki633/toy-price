import { Module } from '@nestjs/common';
import { AdaptersModule } from '../adapters/adapters.module';
import { PriceAlertsModule } from '../alerts/price-alerts.module';
import { AdminTokenGuard } from '../common/admin-token.guard';
import { MatchingModule } from '../matching/matching.module';
import { SnapshotsController } from './snapshots.controller';
import { SnapshotsService } from './snapshots.service';

@Module({
  imports: [AdaptersModule, PriceAlertsModule, MatchingModule],
  controllers: [SnapshotsController],
  providers: [SnapshotsService, AdminTokenGuard],
  exports: [SnapshotsService],
})
export class SnapshotsModule {}
