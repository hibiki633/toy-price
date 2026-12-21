import { Module } from '@nestjs/common';
import { AdaptersService } from './adapters.service';
import { MockAdapter } from './mock.adapter';
import { PddAdapter } from './pdd.adapter';
import { TaobaoAdapter } from './taobao.adapter';

@Module({
  providers: [MockAdapter, TaobaoAdapter, PddAdapter, AdaptersService],
  exports: [AdaptersService],
})
export class AdaptersModule {}
