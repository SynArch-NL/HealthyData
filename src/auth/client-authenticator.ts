import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { IncomingHttpHeaders } from 'node:http';

import { APP_CONFIG } from '../infrastructure/db/database.constants';
import type { AppConfig } from '../validation/env.schema';
import { auditJson, auditLog, auditPeer, auditRoute, boundedText } from './audit-line';
import { ALL_SCOPES, ANONYMOUS_CLIENT_ID, type AuthClient } from './auth.config';
import { isCurrent, type PresentedCertificate, presentedCertificate } from './client-certificate';
import { matchSecret, parseBearer } from './client-credentials';
import { markAudited, type RequestClient } from './request-context';

/**
 * The body of every 401, whatever the reason, so a caller cannot tell an unknown id from a wrong
 * secret.
 */
export const AUTHENTICATION_REQUIRED_MESSAGE = 'Authentication required';
export const ON_BEHALF_OF_HEADER = 'x-on-behalf-of';
const ON_BEHALF_OF_MAX_LENGTH = 256;
/**
 * Not printable: control characters (C0, DEL, C1), format characters (soft hyphen, bidirectional
 * overrides) and line or paragraph separators. They could break or disguise a log line or a
 * PostgreSQL setting.
 */
const NOT_PRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
/** Node hands header values over as Latin-1, one character per byte. */
const BEYOND_LATIN1 = /[^\x00-\xff]/;
const ON_BEHALF_OF_INVALID = `${ON_BEHALF_OF_HEADER} must be at most ${ON_BEHALF_OF_MAX_LENGTH} printable characters`;

export type Refusal =
  | 'missing'
  | 'malformed'
  | 'unknown-client'
  | 'wrong-secret'
  // Client certificates (TLS_CLIENT_CERT optional or required):
  | 'unknown-certificate'
  | 'conflicting-credentials'
  | 'certificate-required'
  | 'certificate-not-verified'
  | 'certificate-expired';

/** What the log line of a refusal says about the presented certificate. */
export interface CertificateDetails {
  subject?: string;
  fingerprint: string;
  error?: string;
}

/**
 * A certificate that a request presented under `TLS_CLIENT_CERT=optional` and that did not
 * authenticate it, so the bearer path decided: OpenSSL did not verify it, or it has expired since
 * the handshake.
 */
export interface IgnoredCertificate extends CertificateDetails {
  reason: 'certificate-not-verified' | 'certificate-expired';
}

export type Authentication =
  | { client: RequestClient; certificateExpired?: true; ignoredCertificate?: IgnoredCertificate }
  | {
      refusal: Refusal;
      clientId?: string;
      certificate?: CertificateDetails;
      certificateExpired?: true;
      ignoredCertificate?: IgnoredCertificate;
    };

/** Connections whose ignored certificate has been logged: the certificate is the connection's. */
const ignoredCertificateLogged = new WeakSet<object>();

/** The fields of the log line of a refused authentication. */
export function refusalDetails(
  authentication: Extract<Authentication, { refusal: Refusal }>,
): Record<string, unknown> {
  return {
    reason: authentication.refusal,
    ...(authentication.clientId ? { client: boundedText(authentication.clientId) } : {}),
    ...(authentication.certificate ? { certificate: authentication.certificate } : {}),
    ...(authentication.ignoredCertificate
      ? { ignoredCertificate: authentication.ignoredCertificate }
      : {}),
  };
}

/**
 * `x-on-behalf-of`: optional and opaque, at most 256 printable characters in UTF-8; anything else
 * is a 400. Node decodes header bytes as Latin-1, so the value is decoded again as UTF-8; bytes
 * that are no valid UTF-8 are refused, not replaced. An empty header counts as absent.
 */
export function parseOnBehalfOf(value: string | string[] | undefined): string | undefined {
  if (value === undefined || value === '') {
    return undefined;
  }
  if (typeof value !== 'string' || BEYOND_LATIN1.test(value)) {
    throw new BadRequestException(ON_BEHALF_OF_INVALID);
  }

  let decoded: string;
  try {
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(value, 'latin1'));
  } catch {
    throw new BadRequestException(ON_BEHALF_OF_INVALID);
  }
  if ([...decoded].length > ON_BEHALF_OF_MAX_LENGTH || NOT_PRINTABLE.test(decoded)) {
    throw new BadRequestException(ON_BEHALF_OF_INVALID);
  }

  return decoded;
}

function certificateDetails(certificate: PresentedCertificate): CertificateDetails {
  return {
    // The CN of a certificate that did not authenticate is the caller's choice.
    ...(certificate.commonName !== undefined
      ? { subject: boundedText(certificate.commonName) }
      : {}),
    fingerprint: certificate.fingerprint,
    ...(certificate.verifyError !== undefined ? { error: certificate.verifyError } : {}),
  };
}

/**
 * Who a request is (ADR 0001), from its connection's client certificate and its headers.
 *
 * With `TLS_CLIENT_CERT=optional` or `required`, a certificate that OpenSSL verified against
 * `TLS_CLIENT_CA_FILE` and that is still valid authenticates the client whose `certificateSubject`
 * is its CN; a CN that names no client is refused, without falling back to a bearer credential. A
 * bearer credential next to it must name the same client or is refused; its secret is not checked.
 * Under `optional` a request without such a certificate continues with the bearer credential, and
 * a certificate that did not verify is ignored; under `required` it is refused.
 *
 * Without a certificate: a bearer credential when present; without one, only AUTH_DISABLED may
 * stand in. Shared by the pre-parsing hook, which refuses requests without valid credentials
 * before their body is read, and the guard, which also checks the route's scopes.
 */
@Injectable()
export class ClientAuthenticator {
  private readonly clients: ReadonlyMap<string, AuthClient>;
  private readonly clientsBySubject: ReadonlyMap<string, AuthClient>;
  private readonly anonymous: RequestClient = {
    id: ANONYMOUS_CLIENT_ID,
    scopes: new Set(ALL_SCOPES),
    credential: 'none',
  };

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    this.clients = new Map(config.AUTH_CLIENTS.map((client) => [client.id, client]));
    this.clientsBySubject = new Map(
      config.AUTH_CLIENTS.flatMap((client) =>
        client.certificateSubject !== undefined
          ? [[client.certificateSubject, client] as const]
          : [],
      ),
    );
  }

  /**
   * @param socket the request's connection (`request.raw.socket`), whose client certificate counts
   *   when TLS_CLIENT_CERT is not `off`
   */
  authenticate(headers: IncomingHttpHeaders, socket?: unknown): Authentication {
    const authorization = headers.authorization;
    const bearerPresented = authorization !== undefined && authorization !== '';
    const mode = this.config.TLS_CLIENT_CERT;
    // A certificate that verified at the handshake but has expired since: the connection outlived
    // it. The answer closes the connection, so the client's next one presents its renewed
    // certificate.
    let certificateExpired: true | undefined;
    const certificate = mode !== 'off' ? presentedCertificate(socket) : undefined;

    if (mode !== 'off') {
      if (certificate?.verified && isCurrent(certificate)) {
        const client =
          certificate.commonName !== undefined
            ? this.clientsBySubject.get(certificate.commonName)
            : undefined;
        if (!client) {
          return { refusal: 'unknown-certificate', certificate: certificateDetails(certificate) };
        }
        if (bearerPresented && parseBearer(authorization)?.clientId !== client.id) {
          return {
            refusal: 'conflicting-credentials',
            clientId: client.id,
            certificate: certificateDetails(certificate),
          };
        }
        return {
          client: {
            id: client.id,
            scopes: new Set(client.scopes),
            credential: 'certificate',
            certificate: {
              fingerprint: certificate.fingerprint,
              notAfter: certificate.notAfter.toISOString(),
            },
          },
        };
      }

      if (certificate?.verified) {
        certificateExpired = true;
      }
      if (mode === 'required') {
        if (!certificate) {
          return { refusal: 'certificate-required' };
        }
        return {
          refusal: certificateExpired ? 'certificate-expired' : 'certificate-not-verified',
          certificate: certificateDetails(certificate),
          ...(certificateExpired ? { certificateExpired } : {}),
        };
      }
    }

    // optional (or off, without a certificate): the bearer path decides. Under optional a presented
    // certificate that did not authenticate is reported, so that a caller whose certificate, or its
    // renewal, fails does not fall back to its secret unnoticed.
    const ignoredCertificate: IgnoredCertificate | undefined = certificate
      ? {
          reason: certificateExpired ? 'certificate-expired' : 'certificate-not-verified',
          ...certificateDetails(certificate),
        }
      : undefined;
    const authentication = this.authenticateBearer(authorization);
    return {
      ...authentication,
      ...(certificateExpired ? { certificateExpired } : {}),
      ...(ignoredCertificate ? { ignoredCertificate } : {}),
    };
  }

  private authenticateBearer(authorization: string | undefined): Authentication {
    if (authorization !== undefined && authorization !== '') {
      const credential = parseBearer(authorization);
      if (!credential) {
        return { refusal: 'malformed' };
      }

      const client = this.clients.get(credential.clientId);
      // Hashes and compares also for an unknown id, so the answer takes the same time.
      const matched = matchSecret(client?.secretHashes, credential.secret);
      if (!client) {
        return { refusal: 'unknown-client', clientId: credential.clientId };
      }
      if (!matched) {
        return { refusal: 'wrong-secret', clientId: client.id };
      }

      return { client: { id: client.id, scopes: new Set(client.scopes), credential: 'bearer' } };
    }

    if (this.config.AUTH_DISABLED) {
      return { client: this.anonymous };
    }

    return { refusal: 'missing' };
  }

  /**
   * One warning line with logger context `Audit` when the bearer credential (or, under
   * AUTH_DISABLED, the anonymous client) authenticated a request whose connection presented a
   * client certificate that did not (`TLS_CLIENT_CERT=optional`), once per connection. The request
   * itself is served and audited as usual.
   */
  logIgnoredCertificate(
    request: FastifyRequest,
    client: RequestClient,
    certificate: IgnoredCertificate,
  ): void {
    const connection: object = request.raw.socket ?? request.raw;
    if (ignoredCertificateLogged.has(connection)) {
      return;
    }
    ignoredCertificateLogged.add(connection);
    const { reason, ...details } = certificate;
    auditLog.warn(
      auditJson({
        event: 'certificate-ignored',
        reason,
        client: client.id,
        credential: client.credential,
        certificate: details,
        ...peerField(request),
        method: request.method,
        route: auditRoute(request),
      }),
    );
  }

  /** One warning line with logger context `Audit` for a refused request. */
  logRefusal(request: FastifyRequest, status: number, details: Record<string, unknown>): void {
    writeRefusalLine(request, status, details);
  }
}

/**
 * One warning line with logger context `Audit` for a refused request, on the audit channel, also
 * for a refusal that a handler makes after the guard; the request counts as audited, so no other
 * line follows.
 */
export function writeRefusalLine(
  request: FastifyRequest,
  status: number,
  details: Record<string, unknown>,
): void {
  markAudited(request);
  auditLog.warn(
    auditJson({
      event: 'refused',
      status,
      ...details,
      ...peerField(request),
      method: request.method,
      route: auditRoute(request),
    }),
  );
}

function peerField(request: FastifyRequest): { peer?: string } {
  const peer = auditPeer(request);
  return peer !== undefined ? { peer } : {};
}
