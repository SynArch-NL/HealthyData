import { ConsoleLogger } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';

import { boundedText, escapeLogText, LOG_TEXT_MAX_LENGTH, routeForLog } from '../common/log-text';

/**
 * The audit channel (ADR 0001, decision 4): every line with logger context `Audit` goes here. It is
 * a logger of its own, in the format of the application's, so that LOG_LEVEL, which sets the
 * application's levels, cannot drop the audit trail.
 */
export const auditLog = new ConsoleLogger('Audit', {
  logLevels: ['log', 'warn', 'error', 'fatal'],
});

const peers = new WeakMap<object, string>();

/**
 * Keeps the address of the peer that sent a request, as it arrives: Node forgets it once the
 * connection closes, and a caller that hangs up before its line is written must not leave the line
 * without it. The `onRequest` hook calls it for every request.
 */
export function rememberPeer(request: FastifyRequest): void {
  const peer = request.socket?.remoteAddress;
  if (peer !== undefined) peers.set(request, peer);
}

/**
 * The TCP peer of a request's connection as HD's socket sees it: the calling host when nothing
 * forwards in between (a container runtime's published port, NAT or a load balancer is that hop).
 */
export function auditPeer(request: FastifyRequest): string | undefined {
  return peers.get(request) ?? request.socket?.remoteAddress;
}

/** The most characters a caller-chosen text keeps in an audit line. */
export const AUDIT_TEXT_MAX_LENGTH = LOG_TEXT_MAX_LENGTH;

export { boundedText, routeForLog as auditRoute };

/**
 * The JSON of an audit line, with the characters that can disguise a line in a log viewer written
 * as `\uXXXX` escapes (`escapeLogText`; `JSON.stringify` already escapes C0). It parses to the same
 * value, so a reader that compares values is unaffected; JSON syntax itself is ASCII, so only string
 * contents are touched.
 */
export function auditJson(line: Record<string, unknown>): string {
  return escapeLogText(JSON.stringify(line));
}
