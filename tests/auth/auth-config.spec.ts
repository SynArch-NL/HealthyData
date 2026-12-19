import { describe, expect, it } from 'vitest';

import { authClientsSchema } from '../../src/auth/auth.config';
import { hashSecret } from '../../src/auth/client-credentials';
import { configurationWarnings, parseEnv } from '../../src/validation/env.schema';

const HASH = 'a'.repeat(64);
const OTHER_HASH = 'b'.repeat(64);
const database = {
  DB_HOST: 'localhost',
  DB_NAME: 'onedb',
  DB_USER: 'onedb',
  DB_SSL_CA: '/certs/root_ca.crt',
};
const tls = { TLS_CERT_FILE: '/certs/tls.crt', TLS_KEY_FILE: '/certs/tls.key' };
const client = { id: 'ehr-api', scopes: ['triples:read'], secretHashes: [HASH] };
const env = (overrides: Record<string, string> = {}) => ({
  ...database,
  ...tls,
  AUTH_CLIENTS: JSON.stringify([client]),
  ...overrides,
});

function issues(clients: unknown): string[] {
  const parsed = authClientsSchema.safeParse(clients);
  return parsed.success
    ? []
    : parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
}

describe('AUTH_CLIENTS', () => {
  it('accepts a bearer client, a certificate client and a client with both credential types', () => {
    expect(
      issues([
        client,
        { id: 'audit-tool', scopes: ['validation:audit'], certificateSubject: 'audit-tool' },
        {
          id: 'pipeline-1',
          scopes: ['triples:transaction', 'shapes:write'],
          secretHashes: [HASH, OTHER_HASH],
          certificateSubject: 'pipeline-1',
        },
      ]),
    ).toEqual([]);
  });

  it('restricts the id to lowercase letters, digits and hyphens, without a dot, at most 64 characters', () => {
    for (const id of ['ehr', 'a', '0-app', 'a'.repeat(64)])
      expect(issues([{ ...client, id }])).toEqual([]);
    for (const id of ['', 'EHR', 'ehr.api', '-ehr', 'ehr_api', 'a'.repeat(65), 'ehr api']) {
      expect(issues([{ ...client, id }])).toEqual([expect.stringMatching(/^0\.id: /)]);
    }
  });

  it('requires lowercase hex SHA-256 hashes, one to four of them', () => {
    expect(issues([{ ...client, secretHashes: [HASH.toUpperCase()] }])).toEqual([
      expect.stringMatching(/^0\.secretHashes\.0: /),
    ]);
    expect(issues([{ ...client, secretHashes: ['abc'] }])).toEqual([
      expect.stringMatching(/^0\.secretHashes\.0: /),
    ]);
    expect(issues([{ ...client, secretHashes: [] }])).toEqual([
      expect.stringMatching(/^0\.secretHashes: /),
    ]);
    expect(issues([{ ...client, secretHashes: [HASH, HASH, HASH, HASH] }])).toEqual([]);
    expect(issues([{ ...client, secretHashes: [HASH, HASH, HASH, HASH, HASH] }])).toEqual([
      expect.stringMatching(/^0\.secretHashes: /),
    ]);
  });

  it('requires at least one credential type', () => {
    expect(issues([{ id: 'ehr-api', scopes: ['triples:read'] }])).toEqual([
      '0: needs secretHashes or certificateSubject',
    ]);
  });

  it('refuses unknown and missing scopes, and unknown fields', () => {
    expect(issues([{ ...client, scopes: ['triples:delete'] }])).toEqual([
      expect.stringMatching(/^0\.scopes\.0: must be one of/),
    ]);
    expect(issues([{ ...client, scopes: [] }])).toEqual(['0.scopes: must name at least one scope']);
    expect(issues([{ ...client, secretHash: HASH }])).toEqual([
      expect.stringMatching(/^0: Unrecognized key/),
    ]);
  });

  // triple-mutation-token named the removed x-triple-mutation-token in audit lines; it stays reserved.
  it('refuses the client ids that HD uses or has used itself', () => {
    for (const id of ['anonymous', 'triple-mutation-token', 'system']) {
      expect(issues([{ ...client, id }])).toEqual([
        `0.id: is reserved (triple-mutation-token, anonymous, system)`,
      ]);
    }
  });

  it('refuses duplicate ids and duplicate certificate subjects', () => {
    expect(issues([client, { ...client, scopes: ['triples:write'] }])).toEqual([
      '1.id: duplicate client id ehr-api',
    ]);
    expect(
      issues([
        { id: 'a', scopes: ['triples:read'], certificateSubject: 'same' },
        { id: 'b', scopes: ['triples:read'], certificateSubject: 'same' },
      ]),
    ).toEqual(['1.certificateSubject: duplicate certificateSubject same']);
  });

  it('is parsed from JSON by parseEnv, with duplicate scopes removed', () => {
    const config = parseEnv(
      env({
        AUTH_CLIENTS: JSON.stringify([{ ...client, scopes: ['triples:read', 'triples:read'] }]),
      }),
    );
    expect(config.AUTH_CLIENTS).toEqual([{ ...client, scopes: ['triples:read'] }]);
    // Also in production, where the refinements on the whole environment used to run on the unparsed value.
    for (const NODE_ENV of ['development', 'test', 'production']) {
      expect(() => parseEnv(env({ NODE_ENV, AUTH_CLIENTS: '{not json' }))).toThrow(
        'Invalid environment configuration: AUTH_CLIENTS: must be a JSON array of clients',
      );
    }
    expect(() => parseEnv(env({ AUTH_CLIENTS: JSON.stringify(client) }))).toThrow(
      'Invalid environment configuration: AUTH_CLIENTS: Invalid input: expected array',
    );
  });
});

describe('startup refusals', () => {
  it('names a required variable that is not set', () => {
    for (const name of ['DB_HOST', 'DB_NAME', 'DB_USER']) {
      const withoutIt = Object.fromEntries(Object.entries(env()).filter(([key]) => key !== name));
      expect(() => parseEnv(withoutIt)).toThrow(
        new RegExp(`^Invalid environment configuration: ${name}: `),
      );
    }
  });

  it('refuses an empty client list unless AUTH_DISABLED=true, in every environment', () => {
    for (const NODE_ENV of ['development', 'test', 'production']) {
      expect(() => parseEnv(env({ NODE_ENV, AUTH_CLIENTS: '' }))).toThrow(
        'Invalid environment configuration: AUTH_CLIENTS: at least one client is required unless AUTH_DISABLED=true',
      );
      expect(() => parseEnv(env({ NODE_ENV, AUTH_CLIENTS: '[]' }))).toThrow(
        'AUTH_CLIENTS: at least one client is required',
      );
    }
    expect(() => parseEnv({ ...database, ...tls })).toThrow(
      'AUTH_CLIENTS: at least one client is required',
    );
    expect(
      parseEnv(env({ NODE_ENV: 'development', AUTH_CLIENTS: '[]', AUTH_DISABLED: 'true' }))
        .AUTH_DISABLED,
    ).toBe(true);
  });

  // Without NODE_ENV, or with an empty one, HD runs as production (ADR 0011).
  const production: [string, Record<string, string>][] = [
    ['NODE_ENV=production', { NODE_ENV: 'production' }],
    ['no NODE_ENV', {}],
    ['an empty NODE_ENV', { NODE_ENV: '' }],
  ];

  it('runs as production without NODE_ENV or with an empty one', () => {
    expect(parseEnv(env()).NODE_ENV).toBe('production');
    expect(parseEnv(env({ NODE_ENV: '' })).NODE_ENV).toBe('production');
    expect(() => parseEnv(env({ NODE_ENV: 'staging' }))).toThrow('NODE_ENV');
  });

  it.each(production)('refuses AUTH_DISABLED=true and TLS_MODE=off with %s', (_name, mode) => {
    expect(() => parseEnv(env({ ...mode, AUTH_DISABLED: 'true' }))).toThrow(
      'Invalid environment configuration: AUTH_DISABLED: AUTH_DISABLED=true needs NODE_ENV=development or test (without NODE_ENV HD runs as production)',
    );
    expect(() => parseEnv(env({ ...mode, TLS_MODE: 'off' }))).toThrow(
      'Invalid environment configuration: TLS_MODE: TLS_MODE=off needs NODE_ENV=development or test (without NODE_ENV HD runs as production)',
    );
    expect(parseEnv(env(mode)).TLS_MODE).toBe('required');
  });

  it.each(['development', 'test'])(
    'allows the development switches with NODE_ENV=%s',
    (NODE_ENV) => {
      expect(parseEnv(env({ NODE_ENV, TLS_MODE: 'off', AUTH_DISABLED: 'true' }))).toMatchObject({
        TLS_MODE: 'off',
        AUTH_DISABLED: true,
      });
    },
  );

  it.each(production)(
    'refuses the public secret of the development client with %s',
    (_name, mode) => {
      const development = JSON.stringify([
        {
          id: 'hd-dev',
          scopes: ['triples:read'],
          secretHashes: [HASH, hashSecret('development-only-secret-of-the-hd-dev-stack')],
        },
      ]);
      expect(
        parseEnv(env({ NODE_ENV: 'development', AUTH_CLIENTS: development })).AUTH_CLIENTS,
      ).toHaveLength(1);
      expect(() => parseEnv(env({ ...mode, AUTH_CLIENTS: development }))).toThrow(
        'Invalid environment configuration: AUTH_CLIENTS: the secret of the development client is public: it needs NODE_ENV=development or test (without NODE_ENV HD runs as production)',
      );
    },
  );

  it('requires the certificate files when TLS is required, the default', () => {
    expect(() => parseEnv({ ...database, AUTH_CLIENTS: JSON.stringify([client]) })).toThrow(
      'Invalid environment configuration: TLS_CERT_FILE: required when TLS_MODE=required; TLS_KEY_FILE: required when TLS_MODE=required',
    );
    expect(parseEnv(env())).toMatchObject({
      TLS_MODE: 'required',
      TLS_MIN_VERSION: 'TLSv1.2',
      TLS_CLIENT_CERT: 'off',
      ...tls,
    });
    expect(parseEnv(env({ TLS_MIN_VERSION: 'TLSv1.3' })).TLS_MIN_VERSION).toBe('TLSv1.3');
    expect(() => parseEnv(env({ TLS_MIN_VERSION: 'TLSv1.1' }))).toThrow('TLS_MIN_VERSION');
  });

  it('parses the client-certificate settings of phase 1b.2 and checks that they are complete', () => {
    expect(
      parseEnv(env({ TLS_CLIENT_CERT: 'optional', TLS_CLIENT_CA_FILE: '/certs/root_ca.crt' })),
    ).toMatchObject({ TLS_CLIENT_CERT: 'optional' });
    expect(
      parseEnv(env({ TLS_CLIENT_CERT: 'required', TLS_CLIENT_CA_FILE: '/certs/root_ca.crt' })),
    ).toMatchObject({ TLS_CLIENT_CERT: 'required' });
    expect(() => parseEnv(env({ TLS_CLIENT_CERT: 'required' }))).toThrow(
      'TLS_CLIENT_CA_FILE: required when TLS_CLIENT_CERT is optional or required',
    );
    expect(() => parseEnv(env({ TLS_CLIENT_CERT: 'yes' }))).toThrow('TLS_CLIENT_CERT');
    expect(() =>
      parseEnv(
        env({
          NODE_ENV: 'development',
          TLS_MODE: 'off',
          AUTH_DISABLED: 'true',
          TLS_CLIENT_CERT: 'optional',
          TLS_CLIENT_CA_FILE: '/ca',
        }),
      ),
    ).toThrow('TLS_CLIENT_CERT: client certificates need TLS_MODE=required');
    expect(() =>
      parseEnv(
        env({
          TLS_CLIENT_CERT: 'optional',
          TLS_CLIENT_CA_FILE: '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----',
        }),
      ),
    ).toThrow('TLS_CLIENT_CA_FILE: must be a file path, not PEM content');
    // Without a certificate there is nothing for the anonymous client of AUTH_DISABLED to stand in for.
    expect(() =>
      parseEnv(
        env({
          NODE_ENV: 'development',
          AUTH_DISABLED: 'true',
          TLS_CLIENT_CERT: 'required',
          TLS_CLIENT_CA_FILE: '/ca',
        }),
      ),
    ).toThrow('AUTH_DISABLED: AUTH_DISABLED=true cannot be combined with TLS_CLIENT_CERT=required');
    expect(
      parseEnv(
        env({
          NODE_ENV: 'development',
          AUTH_DISABLED: 'true',
          TLS_CLIENT_CERT: 'optional',
          TLS_CLIENT_CA_FILE: '/ca',
        }),
      ),
    ).toMatchObject({ AUTH_DISABLED: true, TLS_CLIENT_CERT: 'optional' });
  });

  it('refuses a TRIPLE_MUTATION_TOKEN in every environment now that the token is removed, and ignores an empty one', () => {
    const refusal =
      'TRIPLE_MUTATION_TOKEN: removed: the x-triple-mutation-token header no longer authenticates anything. Give the caller a client in AUTH_CLIENTS with the triples:transaction scope (and shapes:write to change shapes), and unset TRIPLE_MUTATION_TOKEN';
    for (const NODE_ENV of ['development', 'test', 'production']) {
      for (const token of ['x'.repeat(40), 'short', ' ']) {
        expect(() => parseEnv(env({ NODE_ENV, TRIPLE_MUTATION_TOKEN: token }))).toThrow(
          `Invalid environment configuration: ${refusal}`,
        );
      }
    }
    // Next to other issues: one message with all of them.
    expect(() =>
      parseEnv(env({ TLS_MIN_VERSION: 'TLSv1.1', TRIPLE_MUTATION_TOKEN: 'legacy' })),
    ).toThrow(
      /^Invalid environment configuration: TLS_MIN_VERSION: .+; TRIPLE_MUTATION_TOKEN: removed: /,
    );
    // Copies of an older .env.example carry an empty TRIPLE_MUTATION_TOKEN=.
    const config = parseEnv(env({ TRIPLE_MUTATION_TOKEN: '' }));
    expect(config).not.toHaveProperty('TRIPLE_MUTATION_TOKEN');
    expect(configurationWarnings(config)).toEqual([]);
  });
});

describe('configuration warnings', () => {
  it('warns about plain HTTP, disabled authentication and the development secret', () => {
    expect(configurationWarnings(parseEnv(env()))).toEqual([]);

    const warnings = configurationWarnings(
      parseEnv(
        env({
          NODE_ENV: 'development',
          TLS_MODE: 'off',
          AUTH_DISABLED: 'true',
        }),
      ),
    );
    expect(warnings).toEqual([
      expect.stringContaining('TLS_MODE=off'),
      expect.stringContaining('AUTH_DISABLED=true'),
    ]);
    const development = JSON.stringify([
      {
        id: 'hd-dev',
        scopes: ['triples:read'],
        secretHashes: [hashSecret('development-only-secret-of-the-hd-dev-stack')],
      },
    ]);
    expect(
      configurationWarnings(parseEnv(env({ NODE_ENV: 'development', AUTH_CLIENTS: development }))),
    ).toEqual([expect.stringContaining("the development client's secret, which is public")]);
    // Under required no secret authenticates, the public one included.
    const developmentWithCertificate = JSON.stringify([
      { ...JSON.parse(development)[0], certificateSubject: 'hd-dev' },
    ]);
    expect(
      configurationWarnings(
        parseEnv(
          env({
            NODE_ENV: 'development',
            AUTH_CLIENTS: developmentWithCertificate,
            TLS_CLIENT_CERT: 'required',
            TLS_CLIENT_CA_FILE: '/ca',
          }),
        ),
      ),
    ).toEqual(['TLS_CLIENT_CERT=required: the secretHashes of hd-dev are not used; remove them.']);
    expect(
      configurationWarnings(
        parseEnv(env({ TLS_CLIENT_CERT: 'optional', TLS_CLIENT_CA_FILE: '/ca' })),
      ),
    ).toEqual([]);
  });

  it('warns about certificate subjects that are not used and clients that cannot authenticate', () => {
    const clients = JSON.stringify([
      { id: 'bearer-only', scopes: ['triples:read'], secretHashes: [HASH] },
      { id: 'both', scopes: ['triples:read'], secretHashes: [HASH], certificateSubject: 'both' },
      { id: 'certificate-only', scopes: ['triples:read'], certificateSubject: 'certificate-only' },
    ]);
    const certificates = { TLS_CLIENT_CA_FILE: '/ca', AUTH_CLIENTS: clients };

    expect(configurationWarnings(parseEnv(env({ AUTH_CLIENTS: clients })))).toEqual([
      'TLS_CLIENT_CERT=off: the certificateSubject of both, certificate-only is not used; these clients authenticate with their bearer secret only.',
    ]);
    expect(
      configurationWarnings(parseEnv(env({ ...certificates, TLS_CLIENT_CERT: 'optional' }))),
    ).toEqual([]);
    expect(
      configurationWarnings(parseEnv(env({ ...certificates, TLS_CLIENT_CERT: 'required' }))),
    ).toEqual([
      'TLS_CLIENT_CERT=required: bearer-only cannot authenticate, having no certificateSubject; every request outside /health and /docs needs a client certificate.',
      'TLS_CLIENT_CERT=required: the secretHashes of both are not used; remove them.',
    ]);
    const switched = JSON.stringify([
      { id: 'certificate-only', scopes: ['triples:read'], certificateSubject: 'certificate-only' },
    ]);
    expect(
      configurationWarnings(
        parseEnv(
          env({ TLS_CLIENT_CA_FILE: '/ca', AUTH_CLIENTS: switched, TLS_CLIENT_CERT: 'required' }),
        ),
      ),
    ).toEqual([]);
  });
});
