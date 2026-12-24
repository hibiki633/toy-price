import { Body, Controller, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { RateLimit, RateLimitGuard } from '../common/rate-limit.guard';
import { AuthService, type LoginResult } from './auth.service';
import { WechatLoginDto } from './dto/wechat-login.dto';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('wechat-login')
  @HttpCode(HttpStatus.OK)
  @UseGuards(RateLimitGuard)
  @RateLimit({
    keyPrefix: 'auth:wechat-login',
    windowMsEnvKey: 'RATE_LIMIT_AUTH_WINDOW_MS',
    defaultWindowMs: 60_000,
    maxEnvKey: 'RATE_LIMIT_AUTH_MAX',
    defaultMax: 30,
  })
  @ApiOperation({ summary: '微信小程序 code 登录并换取 JWT' })
  wechatLogin(@Body() dto: WechatLoginDto): Promise<LoginResult> {
    return this.authService.loginWithWechatCode(dto.code);
  }
}
