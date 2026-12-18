import { describe, expect, it } from 'vitest';

import { AUDIT_TEXT_MAX_LENGTH } from '../../src/auth/audit-line';
import { ClientAuthenticator, refusalDetails } from '../../src/auth/client-authenticator';
import type { AppConfig } from '../../src/validation/env.schema';

/**
 * A TLS socket as far as `presentedCertificate` reads it. OpenSSL refuses to issue a CN longer
 * than 64 characters, but a certificate made by other means can carry one, so the bound is tested
 * with a socket that presents such a certificate.
 */
function socketPresenting(commonName: string): object {
  const now = Date.now();
  return {
    authorized: true,
    authorizationError: null,
    getPeerCertificate: () => ({
      raw: Buffer.from('certificate'),
      subject: { CN: commonName },
      valid_from: new Date(now - 60_000).toUTCString(),
      valid_to: new Date(now + 60_000).toUTCString(),
      fingerprint256: 'AB:CD',
    }),
  };
}

describe('ClientAuthenticator', () => {
  const config = {
    TLS_CLIENT_CERT: 'optional',
    AUTH_DISABLED: false,
    AUTH_CLIENTS: [{ id: 'reader', scopes: ['triples:read'], certificateSubject: 'reader' }],
  } as unknown as AppConfig;

  it('bounds the CN of a presented certificate in the refusal it reports', () => {
    const authentication = new ClientAuthenticator(config).authenticate(
      {},
      socketPresenting('x'.repeat(5000)),
    );
    expect('refusal' in authentication && authentication.refusal).toBe('unknown-certificate');
    if (!('refusal' in authentication)) return;

    const details = refusalDetails(authentication) as {
      certificate: { subject: string; fingerprint: string };
    };
    expect(details.certificate.subject).toBe(`${'x'.repeat(AUDIT_TEXT_MAX_LENGTH)}…[truncated]`);
    expect(details.certificate.fingerprint).toBe('abcd');
  });
});
