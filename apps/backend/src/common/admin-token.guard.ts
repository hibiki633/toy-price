import { timingSafeEqual } from 'node:crypto';
import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { parseBooleanEnv } from './runtime-config.util';

function isTokenEqual(provided: string | undefined, expected: string): boolean {
  if (!provided) return false;
  const providedBuf = Buffer.from(provided, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(providedBuf, expectedBuf);
}

/**
 * 管理接口令牌守卫（复用 SNAPSHOT_ADMIN_TOKEN 校验 x-admin-token 请求头）
 * - 已配置 SNAPSHOT_ADMIN_TOKEN 时，必须与请求头完全一致（常量时间比较）
 * - 未配置时默认拒绝访问；仅在非生产环境且显式设置 ADMIN_ALLOW_ANONYMOUS_DEV=true 时放行
 */
@Injectable()
export class AdminTokenGuard implements CanActivate {
  constructor(private readonly configService: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    const rawHeader = req?.headers?.['x-admin-token'];
    const providedToken = typeof rawHeader === 'string' ? rawHeader : undefined;

    const expectedToken = this.configService.get<string>('SNAPSHOT_ADMIN_TOKEN')?.trim();
    const nodeEnv = String(this.configService.get<string>('NODE_ENV', 'development'))
      .trim()
      .toLowerCase();

    if (expectedToken) {
      if (!isTokenEqual(providedToken, expectedToken)) {
        throw new ForbiddenException('无效的管理令牌');
      }
      return true;
    }

    if (nodeEnv === 'production') {
      throw new ForbiddenException('生产环境必须配置 SNAPSHOT_ADMIN_TOKEN 才能访问管理接口');
    }

    const allowAnonymousDev = parseBooleanEnv(
      this.configService.get<string>('ADMIN_ALLOW_ANONYMOUS_DEV'),
      false,
    );
    if (allowAnonymousDev) {
      return true;
    }

    throw new ForbiddenException(
      '未配置 SNAPSHOT_ADMIN_TOKEN；如需非生产环境匿名调试，请显式设置 ADMIN_ALLOW_ANONYMOUS_DEV=true',
    );
  }
}
