import { Controller, Get, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { sanitizeErrorSummary } from '../common/error-sanitize.util';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';

export interface HealthCheckResult {
  status: 'ok' | 'degraded';
  database: boolean;
  redis: boolean;
}

@ApiTags('health')
@Controller('health')
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  constructor(
    private readonly prismaService: PrismaService,
    private readonly redisService: RedisService,
  ) {}

  @Get()
  @ApiOperation({ summary: '服务健康检查（探测 MySQL 与 Redis 连通性）' })
  async check(): Promise<HealthCheckResult> {
    const [database, redis] = await Promise.all([this.checkDatabase(), this.redisService.ping()]);

    if (!database) {
      throw new ServiceUnavailableException('Database connectivity check failed');
    }

    return {
      status: redis ? 'ok' : 'degraded',
      database,
      redis,
    };
  }

  private async checkDatabase(): Promise<boolean> {
    try {
      await this.prismaService.$queryRaw`SELECT 1`;
      return true;
    } catch (error) {
      this.logger.warn(`Health check MySQL probe failed: ${sanitizeErrorSummary(error)}`);
      return false;
    }
  }
}
