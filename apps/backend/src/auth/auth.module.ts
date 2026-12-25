import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { RateLimitGuard } from '../common/rate-limit.guard';
import { parseBooleanEnv } from '../common/runtime-config.util';
import { AuthController } from './auth.controller';
import { JwtAuthGuard, OptionalJwtAuthGuard } from './auth.guard';
import { AuthService } from './auth.service';

const DEV_JWT_SECRET_FALLBACK = 'toy-price-dev-jwt-secret-change-me';
const MIN_PRODUCTION_JWT_SECRET_LENGTH = 32;
const DISALLOWED_PRODUCTION_JWT_SECRET_PATTERNS: readonly RegExp[] = [
  /^change[_-]?me/i,
  /^toy-price-dev-jwt-secret/i,
  /^your[_-]?jwt[_-]?secret/i,
  /^replace[_-]?me/i,
  /^dev[_-]?secret/i,
];

/**
 * 解析并校验 JWT 签名密钥：
 * - 生产环境强制要求非空、非占位符/开发默认值且长度至少 32 位
 * - 非生产环境未配置 JWT_SECRET 时默认拒绝，仅当显式设置 AUTH_DEV_FALLBACK=true 时允许开发态回退密钥
 */
export function resolveJwtSecret(configService: ConfigService): string {
  const nodeEnv = (configService.get<string>('NODE_ENV', 'development') ?? 'development')
    .trim()
    .toLowerCase();
  const secret = (configService.get<string>('JWT_SECRET') ?? '').trim();

  if (nodeEnv === 'production') {
    if (!secret) {
      throw new Error('JWT_SECRET must be set in production');
    }
    if (DISALLOWED_PRODUCTION_JWT_SECRET_PATTERNS.some((pattern) => pattern.test(secret))) {
      throw new Error('JWT_SECRET must not use a placeholder or development default in production');
    }
    if (secret.length < MIN_PRODUCTION_JWT_SECRET_LENGTH) {
      throw new Error(
        `JWT_SECRET must be at least ${MIN_PRODUCTION_JWT_SECRET_LENGTH} characters in production`,
      );
    }
    return secret;
  }

  if (secret) {
    return secret;
  }

  const allowDevFallback = parseBooleanEnv(configService.get<string>('AUTH_DEV_FALLBACK'), false);
  if (allowDevFallback) {
    return DEV_JWT_SECRET_FALLBACK;
  }

  throw new Error(
    'JWT_SECRET must be configured (or explicitly set AUTH_DEV_FALLBACK=true in non-production)',
  );
}

@Global()
@Module({
  imports: [
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const secret = resolveJwtSecret(configService);
        const expiresIn =
          (configService.get<string>('JWT_EXPIRES_IN', '7d') ?? '7d').trim() || '7d';
        return {
          secret,
          signOptions: {
            expiresIn: expiresIn as never,
          },
        };
      },
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, JwtAuthGuard, OptionalJwtAuthGuard, RateLimitGuard],
  exports: [JwtModule, JwtAuthGuard, OptionalJwtAuthGuard],
})
export class AuthModule {}
