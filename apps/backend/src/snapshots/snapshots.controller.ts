import { Controller, Get, Post, UseGuards } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AdminTokenGuard } from '../common/admin-token.guard';
import {
  SnapshotsService,
  type SnapshotRunSummary,
  type SnapshotsStatusDto,
} from './snapshots.service';

@ApiTags('snapshots')
@Controller('snapshots')
export class SnapshotsController {
  constructor(private readonly snapshotsService: SnapshotsService) {}

  @Get('status')
  @UseGuards(AdminTokenGuard)
  @ApiOperation({ summary: '查询平台适配器配置与价格快照任务状态' })
  @ApiHeader({
    name: 'x-admin-token',
    required: false,
    description: '配置 SNAPSHOT_ADMIN_TOKEN 后必填',
  })
  getStatus(): SnapshotsStatusDto {
    return this.snapshotsService.getStatus();
  }

  @Post('run')
  @UseGuards(AdminTokenGuard)
  @ApiOperation({ summary: '手动触发一次价格同步与当日快照任务' })
  @ApiHeader({
    name: 'x-admin-token',
    required: false,
    description: '配置 SNAPSHOT_ADMIN_TOKEN 后必填',
  })
  async runNow(): Promise<SnapshotRunSummary> {
    return this.snapshotsService.runScheduledSync();
  }
}
