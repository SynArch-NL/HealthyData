import 'reflect-metadata';

import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestFastifyApplication } from '@nestjs/platform-fastify';

import { AppModule } from './app.module';
import { configureHttpApp } from './app.setup';
import { createLogLevels } from './common/logging/log-levels';
import { createHttpAdapter } from './http-adapter';
import { TlsContextService } from './infrastructure/tls/tls-context.service';
import { configurationWarnings, parseEnv } from './config/env.schema';

async function bootstrap(): Promise<void> {
  const config = parseEnv(process.env);

  // The application takes this configuration, so that HD parses its environment once.
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule.forRoot(config),
    createHttpAdapter(config),
    { bufferLogs: true },
  );

  app.useLogger(createLogLevels(config.LOG_LEVEL));
  configureHttpApp(app);

  for (const warning of configurationWarnings(config)) {
    Logger.warn(warning, 'Bootstrap');
  }

  // Serves the current certificate and swaps it on renewal, without a restart.
  app.get(TlsContextService).attach(app.getHttpServer());

  await app.listen(config.PORT, config.HOST);

  const scheme = config.TLS_MODE === 'required' ? 'https' : 'http';
  Logger.log(`HTTP server listening at ${scheme}://${config.HOST}:${config.PORT}`, 'Bootstrap');
}

bootstrap().catch((error: unknown) => {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);

  Logger.error(message, undefined, 'Bootstrap');
  process.exitCode = 1;
});
