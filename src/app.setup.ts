import { ValidationPipe } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';

interface ConfigureHttpAppOptions {
  enableSwagger?: boolean;
}

export function configureHttpApp(
  app: NestFastifyApplication,
  options: ConfigureHttpAppOptions = {},
): void {
  app.useGlobalFilters(new AllExceptionsFilter());
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );
  app.enableShutdownHooks();

  if (options.enableSwagger ?? true) {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder()
        .setTitle('HealthyData OneDB Core API')
        .setDescription(
          [
            'Generic OneDB core API on top of the existing PostgreSQL schema.',
            'Persistent storage goes exclusively through Triples, valueList, dataTypes and the existing dt* tables.',
            'There are deliberately no separate /specification, /mapping or /data endpoint families: the core API treats triples semantically neutrally.',
          ].join(' '),
        )
        .setVersion('0.1.0')
        .build(),
    );

    SwaggerModule.setup('docs', app, document, {
      jsonDocumentUrl: 'docs/openapi.json',
    });
  }
}
