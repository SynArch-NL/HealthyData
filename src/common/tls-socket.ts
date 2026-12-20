import type { TLSSocket } from 'node:tls';

/**
 * Whether a socket is a TLS socket, which has the certificate of its peer: a request's connection
 * on the HTTPS listener, or a connection of `pg` with TLS.
 */
export function isTlsSocket(socket: unknown): socket is TLSSocket {
  return (
    typeof socket === 'object' &&
    socket !== null &&
    typeof (socket as Partial<TLSSocket>).getPeerCertificate === 'function'
  );
}
