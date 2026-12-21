import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { GlobalExceptionFilter } from './common/http-exception.filter';
import { ResponseInterceptor } from './common/response.interceptor';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);

  const apiPrefix = process.env['API_PREFIX'] ?? 'api';
  const apiVersion = process.env['API_VERSION'] ?? 'v1';
  app.setGlobalPrefix(`${apiPrefix}/${apiVersion}`);

  app.enableCors();
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );
  app.useGlobalFilters(new GlobalExceptionFilter());
  app.useGlobalInterceptors(new ResponseInterceptor());

  const swaggerConfig = new DocumentBuilder()
    .setTitle('Toy Price API')
    .setDescription('玩具商品搜索与跨平台比价微信小程序后端接口文档')
    .setVersion('0.1.0')
    .build();
  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('docs', app, document);

  const port = Number(process.env['PORT'] ?? 3000);
  await app.listen(port);
  console.log(`Toy Price API running at http://localhost:${port}/${apiPrefix}/${apiVersion}`);
  console.log(`Swagger docs available at http://localhost:${port}/docs`);
}

void bootstrap();
