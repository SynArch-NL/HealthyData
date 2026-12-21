import {
  type CallHandler,
  type ExecutionContext,
  Inject,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { type Observable, tap } from 'rxjs';

import { resolveStatusCode } from '../common/filters/all-exceptions.filter';
import { APP_CONFIG } from '../config/config.constants';
import type { AppConfig } from '../config/env.schema';
import { auditJson, auditLog, auditPeer, auditRoute } from './audit-line';
import { type Scope, WRITE_SCOPES } from '../config/auth.config';
import {
  getRequestClient,
  markAudited,
  notProcessed,
  type RequestClient,
  wasAudited,
  wasCommitted,
} from '../common/request-context';
import { REQUIRED_SCOPES } from './require-scopes.decorator';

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
    return {
      inserted: record.insertedCount,
      deleted: record.deletedCount,
      ...(record.dryRun === true ? { dryRun: true as const } : {}),
    };
  }
  if (typeof record.total === 'number' && typeof record.succeeded === 'number') {
    return {
      batchSize: record.total,
      inserted: record.succeeded,
      ...(typeof record.failed === 'number' ? { failed: record.failed } : {}),
    };
  }
  if (typeof record.tripleId === 'string') {
    return { inserted: 1 };
  }

  return {};
}

/**
 * One structured log line per write request (ADR 0001, decision 4), and per read request with
 * `AUDIT_LOG_READS=true`: the client, its credential type, `x-on-behalf-of`, method, route
 * pattern, status, duration, the counts of the write and whether it committed. Logger context
 * `Audit`, on the audit channel that every LOG_LEVEL writes; requests the guard refuses are logged
 * by the guard.
 */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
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
    const scopes =
      this.reflector.getAllAndOverride<Scope[] | undefined>(REQUIRED_SCOPES, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];
    const mutating = isMutating(scopes);

    if (!client || (!mutating && !this.config.AUDIT_LOG_READS)) {
      return next.handle();
    }

    const started = performance.now();
    return next.handle().pipe(
      tap({
        next: (body) =>
          writeAuditLine(
            client,
            request,
            reply.statusCode,
            elapsed(started),
            mutating ? auditCounts(body) : {},
            mutating,
          ),
        // A handler that refused the request itself has written its refusal line already.
        error: (error: unknown) => {
          if (!wasAudited(request))
            writeAuditLine(
              client,
              request,
              resolveStatusCode(error),
              elapsed(started),
              {},
              mutating,
            );
        },
      }),
    );
  }
}

function elapsed(started: number): number {
  return Math.round(performance.now() - started);
}

/** Whether a route with these scopes changes data: the others are reads. */
export function isMutating(scopes: readonly string[] | undefined): boolean {
  return (scopes ?? []).some((scope) => WRITE_SCOPES.has(scope as Scope));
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
      ? {
          certificate: {
            fingerprint: client.certificate.fingerprint,
            notAfter: client.certificate.notAfter,
          },
        }
      : {}),
  };
}

/**
 * The audit line of a request (`event: request`) on the audit channel; marks the request as
 * audited. A write's line says whether it committed, which its status cannot tell: a write that
 * committed and then failed to answer (a failed read-back, a lost connection) has a `5xx` status
 * and `committed: true`. A best-effort batch that stopped because its client closed the connection
 * says how many items it left (`notProcessed`).
 */
export function writeAuditLine(
  client: RequestClient,
  request: FastifyRequest,
  status: number,
  durationMs: number,
  counts: AuditCounts = {},
  mutating = false,
): void {
  markAudited(request);
  const peer = auditPeer(request);
  const stopped = notProcessed(client);
  auditLog.log(
    auditJson({
      event: 'request',
      ...clientFields(client),
      ...(client.onBehalfOf !== undefined ? { onBehalfOf: client.onBehalfOf } : {}),
      ...(peer !== undefined ? { peer } : {}),
      method: request.method,
      route: auditRoute(request),
      status,
      durationMs,
      ...(mutating ? { committed: wasCommitted(client) } : {}),
      ...counts,
      ...(stopped !== undefined ? { notProcessed: stopped } : {}),
    }),
  );
}
