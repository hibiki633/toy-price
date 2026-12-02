import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppModule } from './app.module';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);
  const config = app.get(ConfigService);

  const port = config.getOrThrow<number>('PORT');
  const apiPrefix = config
    .getOrThrow<string>('API_PREFIX')
    .replace(/^\/+|\/+$/g, '');
  const apiVersion = config
    .getOrThrow<string>('API_VERSION')
    .replace(/^\/+|\/+$/g, '');

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: {
        enableImplicitConversion: true,
      },
    }),
  );

  app.setGlobalPrefix(`${apiPrefix}/${apiVersion}`);
  app.enableShutdownHooks();

  await app.listen(port, '0.0.0.0');

  console.log(
    `Backend server is running on: http://localhost:${port}/${apiPrefix}/${apiVersion}`,
  );
}

void bootstrap();
