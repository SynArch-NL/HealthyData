import type { PeerCertificate, TLSSocket } from 'node:tls';

/**
 * The client certificate presented on a request's connection (phase 1b.2), as far as
 * authentication needs it. OpenSSL verifies it during the handshake against `TLS_CLIENT_CA_FILE`
 * (chain, validity period, key usage for client authentication); the listener does not refuse a
 * connection over it (`rejectUnauthorized: false`), so the guard can answer 401 with a body.
 */
export interface PresentedCertificate {
  /**
   * OpenSSL's verdict at the handshake: chains to TLS_CLIENT_CA_FILE and may authenticate a client.
   */
  verified: boolean;
  /** Why OpenSSL did not verify it, for example `UNABLE_TO_VERIFY_LEAF_SIGNATURE`. */
  verifyError?: string;
  /** The subject's common name; undefined when the subject has none or more than one. */
  commonName?: string;
  notBefore: Date;
  notAfter: Date;
  /**
   * SHA-256 fingerprint of the certificate, for the log: lowercase hex without colons, as
   * `step certificate fingerprint` prints it, so it compares directly with a caller's certificate
   * file.
   */
  fingerprint: string;
}

/**
 * The certificates of TLS connections, read once per connection: they do not change while it lasts.
 */
const certificates = new WeakMap<object, PresentedCertificate | null>();

function isTlsSocket(socket: unknown): socket is TLSSocket {
  return (
    typeof socket === 'object' &&
    socket !== null &&
    typeof (socket as Partial<TLSSocket>).getPeerCertificate === 'function'
  );
}

/**
 * Node's `fingerprint256` (`AB:CD:…`) in the form `step certificate fingerprint` prints (`abcd…`).
 */
export function normalizeFingerprint(fingerprint256: string): string {
  return fingerprint256.replaceAll(':', '').toLowerCase();
}

function commonNameOf(certificate: PeerCertificate): string | undefined {
  const value: unknown = certificate.subject?.CN;
  // Node gives an array for a subject with several CNs; such a certificate names no single client.
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/**
 * The client certificate of a request's connection, or undefined when none was presented or the
 * connection is not TLS (`app.inject()` in the tests, `TLS_MODE=off`).
 */
export function presentedCertificate(socket: unknown): PresentedCertificate | undefined {
  if (!isTlsSocket(socket)) {
    return undefined;
  }

  const known = certificates.get(socket);
  if (known !== undefined) {
    return known ?? undefined;
  }

  const peer = socket.getPeerCertificate();
  // An empty object when the client sent no certificate.
  if (!peer || Object.keys(peer).length === 0 || !peer.raw) {
    certificates.set(socket, null);
    return undefined;
  }

  const verifyError = socket.authorizationError;
  const commonName = commonNameOf(peer);
  const certificate: PresentedCertificate = {
    verified: socket.authorized === true,
    ...(verifyError
      ? { verifyError: verifyError instanceof Error ? verifyError.message : String(verifyError) }
      : {}),
    ...(commonName !== undefined ? { commonName } : {}),
    notBefore: new Date(peer.valid_from),
    notAfter: new Date(peer.valid_to),
    fingerprint: normalizeFingerprint(peer.fingerprint256),
  };
  certificates.set(socket, certificate);
  return certificate;
}

/**
 * Whether the certificate is within its validity period now. OpenSSL checked it at the handshake,
 * but a keep-alive connection can outlive the certificate it was opened with.
 */
export function isCurrent(certificate: PresentedCertificate, now = Date.now()): boolean {
  return certificate.notBefore.getTime() <= now && now <= certificate.notAfter.getTime();
}
