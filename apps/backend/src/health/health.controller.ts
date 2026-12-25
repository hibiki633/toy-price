import {
  Controller,
  Get,
  Inject,
  Logger,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { sanitizeErrorSummary } from '../common/error-sanitize.util';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';

export const HEALTH_PROBE_TIMEOUT_MS = Symbol('HEALTH_PROBE_TIMEOUT_MS');
export const DEFAULT_HEALTH_PROBE_TIMEOUT_MS = 2_000;

export interface LiveCheckResult {
  status: 'ok';
}

export interface HealthCheckResult {
  status: 'ok' | 'degraded';
  database: boolean;
  redis: boolean;
}

@ApiTags('health')
@Controller('health')
export class HealthController {
  private readonly logger = new Logger(HealthController.name);
  private readonly probeTimeoutMs: number;

  constructor(
    private readonly prismaService: PrismaService,
    private readonly redisService: RedisService,
    @Optional() @Inject(HEALTH_PROBE_TIMEOUT_MS) probeTimeoutMs?: number,
  ) {
    this.probeTimeoutMs =
      typeof probeTimeoutMs === 'number' && Number.isFinite(probeTimeoutMs) && probeTimeoutMs > 0
        ? Math.trunc(probeTimeoutMs)
        : DEFAULT_HEALTH_PROBE_TIMEOUT_MS;
  }

  @Get('live')
  @ApiOperation({ summary: '轻量存活探针（不查询 MySQL、不执行 Redis PING）' })
  live(): LiveCheckResult {
    return { status: 'ok' };
  }

  @Get()
  @ApiOperation({ summary: '服务健康检查（探测 MySQL 与 Redis 连通性）' })
  async check(): Promise<HealthCheckResult> {
    const [database, redis] = await Promise.all([this.checkDatabase(), this.checkRedis()]);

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
      await this.withProbeTimeout(() => this.prismaService.$queryRaw`SELECT 1`, 'MySQL');
      return true;
    } catch (error) {
      this.logger.warn(`Health check MySQL probe failed: ${sanitizeErrorSummary(error)}`);
      return false;
    }
  }

  private async checkRedis(): Promise<boolean> {
    try {
      return await this.withProbeTimeout(() => this.redisService.ping(), 'Redis');
    } catch (error) {
      this.logger.warn(`Health check Redis probe failed: ${sanitizeErrorSummary(error)}`);
      return false;
    }
  }

  private async withProbeTimeout<T>(probe: () => Promise<T>, label: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`${label} probe timed out after ${this.probeTimeoutMs}ms`));
      }, this.probeTimeoutMs);
    });

    try {
      return await Promise.race([Promise.resolve().then(probe), timeoutPromise]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }
}
