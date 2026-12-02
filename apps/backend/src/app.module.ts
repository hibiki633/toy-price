import { resolve } from 'node:path';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { HealthController } from './health/health.controller';
import { validateEnvironment } from './config/env.validation';
import { DatabaseModule } from './database/database.module';
import { CategoryModule } from './catalog/category/category.module';

@Module({
  imports: [
    DatabaseModule,
    CategoryModule,
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: resolve(__dirname, '../../../.env'),
      validate: validateEnvironment,
    }),
  ],
  controllers: [HealthController],
  providers: [],
})
export class AppModule {}
