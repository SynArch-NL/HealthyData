import { ValidationPipe } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

import { BEARER_SCHEME_DESCRIPTION, documentAuthentication } from './auth/openapi-security';
import { AllExceptionsFilter, logRefusedRequests } from './common/filters/all-exceptions.filter';
import { limitBodyDepth } from './common/json-depth';

interface ConfigureHttpAppOptions {
  enableSwagger?: boolean;
}

export function configureHttpApp(
  app: NestFastifyApplication,
  options: ConfigureHttpAppOptions = {},
): void {
  app.useGlobalFilters(new AllExceptionsFilter());
  logRefusedRequests(app.getHttpAdapter().getInstance());
  // Before the ValidationPipe, which walks a body recursively.
  limitBodyDepth(app.getHttpAdapter().getInstance());
  // After the global pipes of the modules (APP_PIPE), which Nest runs first: RequestMaximaPipe
  // counts the arrays of a body against their maxima before this pipe validates their items.
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );
  app.enableShutdownHooks();

  if (options.enableSwagger ?? true) {
    const document = documentAuthentication(
      SwaggerModule.createDocument(
        app,
        new DocumentBuilder()
          .setTitle('HealthyData OneDB Core API')
          .setDescription(
            [
              'Generic OneDB core API on top of the existing PostgreSQL schema.',
              'Persistent storage stays within the OneDB schema: triples and their typed values.',
              'There are deliberately no domain-specific endpoint families: the core API treats triples semantically neutrally.',
              "Every operation except /health and this document requires a client credential (a bearer secret or a TLS client certificate) with the scope the operation names; HD serves HTTPS with the certificate of its environment's CA.",
            ].join(' '),
          )
          .setVersion('0.1.0')
          .addBearerAuth({
            type: 'http',
            scheme: 'bearer',
            bearerFormat: '<clientId>.<secret>',
            description: BEARER_SCHEME_DESCRIPTION,
          })
          .build(),
      ),
    );

    // The UI and the JSON document only: the module would also serve the document as YAML at
    // /docs-yaml, outside the public /docs prefix and documented nowhere.
    SwaggerModule.setup('docs', app, document, {
      jsonDocumentUrl: 'docs/openapi.json',
      raw: ['json'],
    });
  }
}
