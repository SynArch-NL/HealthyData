import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test, type TestingModule } from '@nestjs/testing';

import { AppModule } from '../src/app.module';
import { configureHttpApp } from '../src/app.setup';
import { createHttpAdapter } from '../src/http-adapter';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import {
  authenticateAsTestClient,
  configureTestAuthEnv,
  type TestClient,
} from './auth/test-client.helper';
import {
  configureOneDbTestEnv,
  ensureOneDbTestDatabase,
  ensureOneDbTestSchema,
} from './onedb-test-db';

// The application bootstrap of the e2e suites: HD's whole application on the test database. A spec
// file starts it here and creates no application of its own on that database
// (tests/source-rules.spec.ts).

export interface TestAppOptions {
  /**
   * The request body limit of `HTTP_BODY_LIMIT_BYTES`, through HD's own adapter; Fastify's 1 MiB of
   * Nest's adapter otherwise.
   */
  bodyLimit?: number;
  /** The clients of `AUTH_CLIENTS`; the all-scope test client otherwise. */
  clients?: readonly TestClient[];
  /**
   * Sends a request without `authorization` as the all-scope test client
   * (`authenticateAsTestClient`); true unless the suite sends its own credentials.
   */
  authenticate?: boolean;
}

/** A started application, its module and its database connection. */
export interface TestApp {
  app: NestFastifyApplication;
  module: TestingModule;
  db: DatabaseService;
}

/**
 * Starts HD's application on the test database, as the e2e suites run it: the environment of the
 * suites (`configureOneDbTestEnv`), the database created and its schema and roles applied
 * (`ensureOneDbTestDatabase`), `AppModule` with the HTTP setup of `main.ts` but without the Swagger
 * UI, ready for `app.inject()`, and the check that its connections reach the disposable database as
 * `onedb_api` (`ensureOneDbTestSchema`). A suite's own settings go into `process.env` before the
 * call. The caller closes the application.
 */
export async function startTestApp(options: TestAppOptions = {}): Promise<TestApp> {
  const [started] = await startTestApps(1, options);
  return started!;
}

/**
 * `count` instances of HD's application on the one test database, as processes behind a load
 * balancer: each with its own module, connection pool and validation worker. As `startTestApp`, for
 * a suite that races two instances.
 */
export async function startTestApps(
  count: number,
  options: TestAppOptions = {},
): Promise<TestApp[]> {
  configureOneDbTestEnv();
  if (options.clients) {
    configureTestAuthEnv(options.clients);
  }
  await ensureOneDbTestDatabase();

  const started: TestApp[] = [];
  for (let instance = 0; instance < count; instance += 1) {
    const module = await Test.createTestingModule({ imports: [AppModule.forRoot()] }).compile();
    const app = module.createNestApplication<NestFastifyApplication>(
      options.bodyLimit === undefined
        ? new FastifyAdapter()
        : createHttpAdapter({ HTTP_BODY_LIMIT_BYTES: options.bodyLimit }),
    );
    configureHttpApp(app, { enableSwagger: false });
    if (options.authenticate !== false) {
      authenticateAsTestClient(app);
    }
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    started.push({ app, module, db: module.get(DatabaseService) });
  }
  await ensureOneDbTestSchema(started[0]!.db);
  return started;
}
