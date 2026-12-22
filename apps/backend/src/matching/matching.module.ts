import { Module } from '@nestjs/common';
import { AdaptersModule } from '../adapters/adapters.module';
import { AdminTokenGuard } from '../common/admin-token.guard';
import { MatchingController } from './matching.controller';
import { OfferClassifyService } from './offer-classify.service';

@Module({
  imports: [AdaptersModule],
  controllers: [MatchingController],
  providers: [OfferClassifyService, AdminTokenGuard],
  exports: [OfferClassifyService],
})
export class MatchingModule {}
