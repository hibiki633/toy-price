import {
  Injectable,
  InternalServerErrorException,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma/prisma.service';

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

  private async resolveWechatIdentity(
    code: string,
  ): Promise<{ openId: string; unionId?: string }> {
    const appId = this.configService.get<string>('WECHAT_APP_ID');
    const appSecret = this.configService.get<string>('WECHAT_APP_SECRET');
    const nodeEnv = this.configService.get<string>('NODE_ENV', 'development');

    if (appId && appSecret) {
      const url = new URL('https://api.weixin.qq.com/sns/jscode2session');
      url.searchParams.set('appid', appId);
      url.searchParams.set('secret', appSecret);
      url.searchParams.set('js_code', code);
      url.searchParams.set('grant_type', 'authorization_code');

      const res = await fetch(url);
      if (!res.ok) {
        throw new UnauthorizedException('Failed to reach WeChat auth service');
      }

      const data = (await res.json()) as WechatSessionResponse;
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

    this.logger.warn(
      'WECHAT_APP_SECRET not configured; using development openId fallback for wx.login code',
    );
    return { openId: `dev_${code}` };
  }
}
