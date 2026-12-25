import {
  BadGatewayException,
  Injectable,
  InternalServerErrorException,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { sanitizeErrorSummary } from '../common/error-sanitize.util';
import { parseBooleanEnv } from '../common/runtime-config.util';
import { PrismaService } from '../prisma/prisma.service';

const DEFAULT_WECHAT_API_URL = 'https://api.weixin.qq.com';
const DEFAULT_WECHAT_TIMEOUT_MS = 5000;

export interface AuthTokenPayload {
  sub: string;
  openId: string;
}

export interface LoginResult {
  accessToken: string;
  user: {
    id: string;
    nickname: string | null;
    avatarUrl: string | null;
  };
}

interface WechatSessionResponse {
  openid?: string;
  unionid?: string;
  errcode?: number;
  errmsg?: string;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
  ) {}

  async loginWithWechatCode(code: string): Promise<LoginResult> {
    const trimmedCode = code.trim();
    if (!trimmedCode) {
      throw new UnauthorizedException('Invalid WeChat login code');
    }

    const { openId, unionId } = await this.resolveWechatIdentity(trimmedCode);

    const user = await this.prisma.user.upsert({
      where: { openId },
      update: {
        ...(unionId ? { unionId } : {}),
      },
      create: {
        openId,
        ...(unionId ? { unionId } : {}),
        nickname: '玩具玩家',
      },
    });

    const payload: AuthTokenPayload = {
      sub: user.id,
      openId: user.openId,
    };
    const accessToken = await this.jwtService.signAsync(payload);

    return {
      accessToken,
      user: {
        id: user.id,
        nickname: user.nickname,
        avatarUrl: user.avatarUrl,
      },
    };
  }

  private async resolveWechatIdentity(code: string): Promise<{ openId: string; unionId?: string }> {
    const appId = (this.configService.get<string>('WECHAT_APP_ID') ?? '').trim();
    const appSecret = (this.configService.get<string>('WECHAT_APP_SECRET') ?? '').trim();
    const nodeEnv = (this.configService.get<string>('NODE_ENV', 'development') ?? 'development')
      .trim()
      .toLowerCase();

    if (appId && appSecret) {
      const apiUrl = (
        (this.configService.get<string>('WECHAT_API_URL', DEFAULT_WECHAT_API_URL) ?? '').trim() ||
        DEFAULT_WECHAT_API_URL
      ).replace(/\/+$/, '');
      const rawTimeout = Number(
        this.configService.get<string | number>('WECHAT_TIMEOUT_MS', DEFAULT_WECHAT_TIMEOUT_MS),
      );
      const timeoutMs =
        Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : DEFAULT_WECHAT_TIMEOUT_MS;

      const url = new URL(`${apiUrl}/sns/jscode2session`);
      url.searchParams.set('appid', appId);
      url.searchParams.set('secret', appSecret);
      url.searchParams.set('js_code', code);
      url.searchParams.set('grant_type', 'authorization_code');

      let res: Response;
      try {
        res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      } catch (error) {
        const summary = sanitizeErrorSummary(error);
        const isTimeout =
          error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
        this.logger.warn(`WeChat jscode2session request failed: ${summary}`);
        if (isTimeout) {
          throw new ServiceUnavailableException('WeChat auth service timed out');
        }
        throw new BadGatewayException('Failed to reach WeChat auth service');
      }

      if (!res.ok) {
        this.logger.warn(`WeChat jscode2session returned HTTP ${res.status}`);
        throw new BadGatewayException('Failed to reach WeChat auth service');
      }

      let data: WechatSessionResponse;
      try {
        const parsed: unknown = await res.json();
        if (!parsed || typeof parsed !== 'object') {
          throw new Error('WeChat jscode2session returned non-object JSON payload');
        }
        data = parsed as WechatSessionResponse;
      } catch (error) {
        const summary = sanitizeErrorSummary(error);
        this.logger.warn(`WeChat jscode2session response parse failed: ${summary}`);
        throw new BadGatewayException('Invalid response from WeChat auth service');
      }

      if (!data.openid || data.errcode) {
        throw new UnauthorizedException(data.errmsg || 'WeChat code exchange failed');
      }

      return {
        openId: data.openid,
        ...(data.unionid ? { unionId: data.unionid } : {}),
      };
    }

    if (nodeEnv === 'production') {
      throw new InternalServerErrorException(
        'WECHAT_APP_ID and WECHAT_APP_SECRET must be configured in production',
      );
    }

    const allowDevFallback = parseBooleanEnv(
      this.configService.get<string>('AUTH_DEV_FALLBACK'),
      false,
    );
    if (!allowDevFallback) {
      throw new InternalServerErrorException(
        'WECHAT_APP_ID and WECHAT_APP_SECRET must be configured (or explicitly set AUTH_DEV_FALLBACK=true in non-production)',
      );
    }

    this.logger.warn(
      'WECHAT_APP_SECRET not configured and AUTH_DEV_FALLBACK=true; using development openId fallback for wx.login code',
    );
    return { openId: `dev_${code}` };
  }
}
