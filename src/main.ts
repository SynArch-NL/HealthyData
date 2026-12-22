import 'reflect-metadata';

import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestFastifyApplication } from '@nestjs/platform-fastify';

import { AppModule } from './app.module';
import { configureHttpApp } from './app.setup';
import { errorMessage } from './common/errors/error-message';
import {
  boundedText,
  escapeLogText,
  LONG_LOG_TEXT_MAX_LENGTH,
  stackForLog,
} from './common/log-text';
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
  // The stack, or a value that is no error with a stack as text: escaped, and its first line cut.
  // The text is HD's and its configuration's, not a caller's: the error of an invalid configuration
  // names every problem on one line, with what the operator has to do, so it is cut only far out.
  const message =
    stackForLog(error, LONG_LOG_TEXT_MAX_LENGTH) ??
    escapeLogText(boundedText(errorMessage(error), LONG_LOG_TEXT_MAX_LENGTH));

  Logger.error(message, undefined, 'Bootstrap');
  process.exitCode = 1;
});
