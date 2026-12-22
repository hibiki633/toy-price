import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { FxService, type FxRateResult } from './fx.service';

@ApiTags('fx')
@Controller('fx')
export class FxController {
  constructor(private readonly fxService: FxService) {}

  @Get('jpy-cny')
  @ApiOperation({ summary: '获取当前日元兑人民币参考汇率' })
  async getJpyToCnyRate(): Promise<FxRateResult> {
    return this.fxService.getJpyToCnyRate();
  }
}
