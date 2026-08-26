import 'dotenv/config';
import 'reflect-metadata';

import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestFastifyApplication } from '@nestjs/platform-fastify';

import { AppModule } from './app.module';
import { configureHttpApp } from './app.setup';
import { createLogLevels } from './common/logging/log-levels';
import { createHttpAdapter } from './http-adapter';
import { parseEnv } from './validation/env.schema';

async function bootstrap(): Promise<void> {
  const config = parseEnv(process.env);

  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    createHttpAdapter(config),
    { bufferLogs: true },
  );

  app.useLogger(createLogLevels(config.LOG_LEVEL));
  configureHttpApp(app);

  await app.listen(config.PORT, config.HOST);

  Logger.log(`HTTP server listening at ${await app.getUrl()}`, 'Bootstrap');
}

bootstrap().catch((error: unknown) => {
  const message = error instanceof Error ? error.stack ?? error.message : String(error);

  Logger.error(message, undefined, 'Bootstrap');
  process.exitCode = 1;
});
