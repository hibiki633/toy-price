import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { RedisService } from '../redis/redis.service';

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(private readonly redisService: RedisService) {}

  @Get()
  @ApiOperation({ summary: '服务健康检查' })
  async check(): Promise<{ status: string; redis: boolean }> {
    const redis = await this.redisService.ping();
    return {
      status: 'ok',
      redis,
    };
  }
}
