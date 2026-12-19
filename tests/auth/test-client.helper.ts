import type { NestFastifyApplication } from '@nestjs/platform-fastify';

import { ALL_SCOPES, type Scope } from '../../src/config/auth.config';
import { generateSecret, hashSecret } from '../../src/auth/client-credentials';

/** The client of the test suites, with a secret generated for each test file. */
export const TEST_CLIENT_ID = 'hd-test';
export const TEST_CLIENT_SECRET = generateSecret();

export interface TestClient {
  id: string;
  secret: string;
  scopes: readonly Scope[];
}

export const TEST_CLIENT: TestClient = {
  id: TEST_CLIENT_ID,
  secret: TEST_CLIENT_SECRET,
  scopes: ALL_SCOPES,
};

/** `AUTH_CLIENTS` for the given clients: the hash of each secret, never the secret. */
export function authClientsJson(clients: readonly TestClient[] = [TEST_CLIENT]): string {
  return JSON.stringify(
    clients.map((client) => ({
      id: client.id,
      scopes: client.scopes,
      secretHashes: [hashSecret(client.secret)],
    })),
  );
}

export function bearer(client: Pick<TestClient, 'id' | 'secret'> = TEST_CLIENT): string {
  return `Bearer ${client.id}.${client.secret}`;
}

/**
 * Plain HTTP and the all-scope test client, whatever the environment says: the suites use
 * `app.inject()` and never open a socket. A `TRIPLE_MUTATION_TOKEN` or `DB_SSL` left in the
 * environment, which HD refuses at startup, is dropped as well (the tests do not load `.env`). The database connection runs without TLS (`DB_SSL_MODE=disable`)
 * unless the environment sets `DB_SSL_MODE`: the CI database has no CA, and the default
 * `verify-full` would need one.
 */
export function configureTestAuthEnv(clients: readonly TestClient[] = [TEST_CLIENT]): void {
  if (!process.env.DB_SSL_MODE) {
    process.env.DB_SSL_MODE = 'disable';
  }
  delete process.env.DB_SSL;
  process.env.TLS_MODE = 'off';
  process.env.AUTH_CLIENTS = authClientsJson(clients);
  delete process.env.AUTH_DISABLED;
  delete process.env.TLS_CLIENT_CERT;
  delete process.env.TRIPLE_MUTATION_TOKEN;
}

/**
 * Sends every request of the app as the test client unless the test sets `authorization` itself
 * (an empty value sends none). Call it before `app.init()`.
 */
export function authenticateAsTestClient(
  app: NestFastifyApplication,
  client: Pick<TestClient, 'id' | 'secret'> = TEST_CLIENT,
): void {
  app
    .getHttpAdapter()
    .getInstance()
    .addHook('onRequest', async (request) => {
      if (request.headers.authorization === undefined) {
        request.headers.authorization = bearer(client);
      }
    });
}
