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
            'Generieke OneDB kern-API bovenop het bestaande PostgreSQL-schema.',
            'Persistente opslag loopt uitsluitend via Triples, valueList, dataTypes en bestaande dt*-tabellen.',
            'Er zijn bewust geen afzonderlijke /specification, /mapping of /data endpointfamilies: de kern-API behandelt triples semantisch neutraal.',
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
