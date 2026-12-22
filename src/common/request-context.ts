import { AsyncLocalStorage } from 'node:async_hooks';

import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import type { Observable } from 'rxjs';

import {
  ALL_SCOPES,
  ANONYMOUS_CLIENT_ID,
  type Scope,
  SYSTEM_CLIENT_ID,
} from '../config/auth.config';

export { ANONYMOUS_CLIENT_ID, SYSTEM_CLIENT_ID };

/**
 * How a request authenticated: a bearer secret, a client certificate (TLS_CLIENT_CERT) or nothing
 * (AUTH_DISABLED); `system` is HD's own work outside a request (`runAsSystem`).
 */
export type CredentialType = 'bearer' | 'certificate' | 'none' | 'system';

/**
 * The client certificate that authenticated a request (`credential: certificate`), for the audit
 * line.
 */
export interface AuthenticatingCertificate {
  /** Lowercase hex without colons, as `step certificate fingerprint` prints it. */
  readonly fingerprint: string;
  /** ISO 8601; a copy for the log, not the `Date` that the per-connection check uses. */
  readonly notAfter: string;
}

/** The authenticated caller of a request. */
export interface RequestClient {
  readonly id: string;
  readonly scopes: ReadonlySet<Scope>;
  readonly credential: CredentialType;
  /**
   * With `credential: certificate`: the certificate, which shows whether a caller uses its renewed
   * one.
   */
  readonly certificate?: AuthenticatingCertificate;
  /** The opaque end-user identifier of `x-on-behalf-of`, verbatim. */
  readonly onBehalfOf?: string;
}

/**
 * HD's own work outside a request, with every scope: tests and tools that call the services
 * directly declare it with `runAsSystem`. Code that finds no client at all treats it as a client
 * without scopes (fail closed).
 */
export const SYSTEM_CLIENT: RequestClient = {
  id: SYSTEM_CLIENT_ID,
  scopes: new Set(ALL_SCOPES),
  credential: 'system',
};

const storage = new AsyncLocalStorage<RequestClient>();
const clientsByRequest = new WeakMap<object, RequestClient>();
const authenticatedBeforeParsing = new WeakMap<object, RequestClient>();
const audited = new WeakSet<object>();
const committedByClient = new WeakSet<RequestClient>();
const notProcessedByClient = new WeakMap<RequestClient, number>();

/**
 * Records that the current request committed a write, so that its audit line says so whatever its
 * response becomes afterwards (a failed read-back, a lost connection). Outside a request it does
 * nothing.
 */
export function markCommitted(): void {
  const client = storage.getStore();
  if (client && client !== SYSTEM_CLIENT) committedByClient.add(client);
}

/** Whether the request of this client committed a write. */
export function wasCommitted(client: RequestClient): boolean {
  return committedByClient.has(client);
}

/**
 * Records that the current request, a best-effort batch, stopped with `count` of its items neither
 * validated nor written because its client closed the connection, for its audit line. Outside a
 * request it does nothing.
 */
export function markNotProcessed(count: number): void {
  const client = storage.getStore();
  if (client && client !== SYSTEM_CLIENT) notProcessedByClient.set(client, count);
}

/** The items that the request of this client left unprocessed (`markNotProcessed`), if any. */
export function notProcessed(client: RequestClient): number | undefined {
  return notProcessedByClient.get(client);
}

/**
 * Records who the `onRequest` hook authenticated, before the body is parsed and before the guard.
 */
export function setAuthenticatedBeforeParsing(request: object, client: RequestClient): void {
  authenticatedBeforeParsing.set(request, client);
}

export function getAuthenticatedBeforeParsing(request: object): RequestClient | undefined {
  return authenticatedBeforeParsing.get(request);
}

/**
 * Records that a request has its audit line (a request line or a refusal), so no other is written.
 */
export function markAudited(request: object): void {
  audited.add(request);
}

export function wasAudited(request: object): boolean {
  return audited.has(request);
}

/** Records the client of a request; the guard calls it after authentication. */
export function setRequestClient(request: object, client: RequestClient): void {
  clientsByRequest.set(request, client);
}

export function getRequestClient(request: object): RequestClient | undefined {
  return clientsByRequest.get(request);
}

/**
 * The client of the request being handled, for code below the controllers (`TripleService` for
 * the shape scope, `DatabaseService` for attribution). Undefined outside a request, such as in
 * scripts and in unit tests that call services directly.
 */
export function currentRequestClient(): RequestClient | undefined {
  return storage.getStore();
}

/** Runs `callback` with `client` as the current request client. */
export function runWithRequestClient<T>(client: RequestClient, callback: () => T): T {
  return storage.run(client, callback);
}

/** Runs `callback` as HD itself (`SYSTEM_CLIENT`), for work that no request starts. */
export function runAsSystem<T>(callback: () => T): T {
  return storage.run(SYSTEM_CLIENT, callback);
}

/**
 * Makes the client that the guard authenticated the current request client for the rest of the
 * request: pipes, the handler and everything it awaits. Nest binds the handler to the async
 * context in which `next.handle()` is called, so calling it inside `run` is enough.
 */
@Injectable()
export class RequestContextInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const client =
      context.getType() === 'http'
        ? getRequestClient(context.switchToHttp().getRequest<object>())
        : undefined;

    return client ? storage.run(client, () => next.handle()) : next.handle();
  }
}
