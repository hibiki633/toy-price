import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { type NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { GlobalExceptionFilter } from './common/http-exception.filter';
import { ResponseInterceptor } from './common/response.interceptor';
import {
  parsePortEnv,
  parseTrustProxy,
  resolveCorsOrigin,
  shouldEnableSwagger,
} from './common/runtime-config.util';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);

  app.enableShutdownHooks();

  const trustProxy = parseTrustProxy(process.env['TRUST_PROXY']);
  if (trustProxy !== false) {
    app.set('trust proxy', trustProxy);
  }

  const apiPrefix = process.env['API_PREFIX'] ?? 'api';
  const apiVersion = process.env['API_VERSION'] ?? 'v1';
  app.setGlobalPrefix(`${apiPrefix}/${apiVersion}`);

  const corsOrigin = resolveCorsOrigin(process.env);
  if (corsOrigin !== false) {
    app.enableCors({
      origin: corsOrigin,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    });
  }

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );
  app.useGlobalFilters(new GlobalExceptionFilter());
  app.useGlobalInterceptors(new ResponseInterceptor());

  const swaggerEnabled = shouldEnableSwagger(process.env);
  if (swaggerEnabled) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Toy Price API')
      .setDescription('玩具商品搜索与跨平台比价微信小程序后端接口文档')
      .setVersion('0.1.0')
      .build();
    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('docs', app, document);
  }

  const port = parsePortEnv(process.env['PORT'], 3000);
  const host = process.env['HOST']?.trim() || '0.0.0.0';
  await app.listen(port, host);
  const previewHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  console.log(`Toy Price API listening at http://${host}:${port}/${apiPrefix}/${apiVersion}`);
  console.log(
    `Local preview available at http://${previewHost}:${port}/${apiPrefix}/${apiVersion}`,
  );
  if (swaggerEnabled) {
    console.log(`Swagger docs available at http://${previewHost}:${port}/docs`);
  }
}

void bootstrap();
