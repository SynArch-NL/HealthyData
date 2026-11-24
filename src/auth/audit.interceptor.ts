import {
  type CallHandler,
  type ExecutionContext,
  Inject,
  Injectable,
  Logger,
  type NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { type Observable, tap } from 'rxjs';

import { resolveStatusCode } from '../common/filters/all-exceptions.filter';
import { APP_CONFIG } from '../infrastructure/db/database.constants';
import type { AppConfig } from '../validation/env.schema';
import { auditJson, auditRoute } from './audit-line';
import type { Scope } from './auth.config';
import { getRequestClient, markAudited, type RequestClient, wasAudited } from './request-context';
import { REQUIRED_SCOPES } from './require-scopes.decorator';

/** Routes with one of these scopes change data; the others are reads. */
const MUTATING_SCOPES: ReadonlySet<Scope> = new Set(['triples:write', 'triples:transaction']);

/** The counts a write reports in its response. */
export interface AuditCounts {
  inserted?: number;
  deleted?: number;
  batchSize?: number;
  failed?: number;
  dryRun?: true;
}

/**
 * Reads the counts from the response of a write route: a created triple, a batch result
 * (`total`, `succeeded`, `failed`) or a transaction result (`insertedCount`, `deletedCount`,
 * `dryRun`). Anything else has no counts.
 */
export function auditCounts(body: unknown): AuditCounts {
  if (typeof body !== 'object' || body === null) {
    return {};
  }

  const record = body as Record<string, unknown>;
  if (typeof record.insertedCount === 'number' && typeof record.deletedCount === 'number') {
    return { inserted: record.insertedCount, deleted: record.deletedCount, ...(record.dryRun === true ? { dryRun: true as const } : {}) };
  }
  if (typeof record.total === 'number' && typeof record.succeeded === 'number') {
    return { batchSize: record.total, inserted: record.succeeded, ...(typeof record.failed === 'number' ? { failed: record.failed } : {}) };
  }
  if (typeof record.tripleId === 'string') {
    return { inserted: 1 };
  }

  return {};
}

/**
 * One structured log line per write request (ADR 0001, decision 4), and per read request with
 * `AUDIT_LOG_READS=true`: the client, its credential type, `x-on-behalf-of`, method, route
 * pattern, status, duration and the counts of the write. Logger context `Audit`; requests the guard
 * refuses are logged by the guard.
 */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
  private readonly logger = new Logger('Audit');

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }

    const http = context.switchToHttp();
    const request = http.getRequest<FastifyRequest>();
    const reply = http.getResponse<FastifyReply>();
    const client = getRequestClient(request);
    const scopes = this.reflector.getAllAndOverride<Scope[] | undefined>(REQUIRED_SCOPES, [context.getHandler(), context.getClass()]) ?? [];
    const mutating = isMutating(scopes);

    if (!client || (!mutating && !this.config.AUDIT_LOG_READS)) {
      return next.handle();
    }

    const started = performance.now();
    return next.handle().pipe(
      tap({
        next: (body) => this.write(client, request, reply.statusCode, started, mutating ? auditCounts(body) : {}),
        // A handler that refused the request itself has written its refusal line already.
        error: (error: unknown) => {
          if (!wasAudited(request)) this.write(client, request, resolveStatusCode(error), started, {});
        },
      }),
    );
  }

  private write(client: RequestClient, request: FastifyRequest, status: number, started: number, counts: AuditCounts): void {
    writeAuditLine(this.logger, client, request, status, Math.round(performance.now() - started), counts);
  }
}

/** Whether a route with these scopes changes data. */
export function isMutating(scopes: readonly string[] | undefined): boolean {
  return (scopes ?? []).some((scope) => MUTATING_SCOPES.has(scope as Scope));
}

/**
 * The fields that name a client in an audit line: its id, its credential type and, for a client
 * certificate, the certificate's fingerprint and expiry.
 */
export function clientFields(client: RequestClient): Record<string, unknown> {
  return {
    client: client.id,
    credential: client.credential,
    ...(client.certificate
      ? { certificate: { fingerprint: client.certificate.fingerprint, notAfter: client.certificate.notAfter } }
      : {}),
  };
}

/** The audit line of a request (`event: request`); marks the request as audited. */
export function writeAuditLine(logger: Logger, client: RequestClient, request: FastifyRequest, status: number, durationMs: number, counts: AuditCounts = {}): void {
  markAudited(request);
  logger.log(
    auditJson({
      event: 'request',
      ...clientFields(client),
      ...(client.onBehalfOf !== undefined ? { onBehalfOf: client.onBehalfOf } : {}),
      method: request.method,
      route: auditRoute(request),
      status,
      durationMs,
      ...counts,
    }),
  );
}
