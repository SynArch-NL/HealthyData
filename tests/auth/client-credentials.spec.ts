import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  generateSecret,
  hashSecret,
  isUsableSecret,
  matchSecret,
  parseBearer,
  safeEqual,
} from '../../src/auth/client-credentials';

describe('parseBearer', () => {
  it('splits a bearer credential on the first dot', () => {
    expect(parseBearer('Bearer ehr-api.s3cret')).toEqual({ clientId: 'ehr-api', secret: 's3cret' });
    expect(parseBearer('Bearer ehr-api.part.with.dots')).toEqual({ clientId: 'ehr-api', secret: 'part.with.dots' });
    expect(parseBearer('bearer ehr-api.s3cret')).toEqual({ clientId: 'ehr-api', secret: 's3cret' });
    expect(parseBearer('  Bearer   ehr-api.abc-_~+/==  ')).toEqual({ clientId: 'ehr-api', secret: 'abc-_~+/==' });
  });

  it('rejects everything else', () => {
    for (const header of [
      undefined,
      '',
      'Bearer',
      'Bearer ',
      'Basic ZWhyOnNlY3JldA==',
      'Bearer ehr-api',
      'Bearer ehr-api.',
      'Bearer .secret',
      'Bearer EHR.secret',
      'Bearer ehr_api.secret',
      'Bearer ehr-api.sec ret',
      'Bearer ehr-api.sec=ret',
      'Bearer ehr-api.sëcret',
      `Bearer ${'a'.repeat(65)}.secret`,
    ]) {
      expect(parseBearer(header)).toBeUndefined();
    }
  });
});

describe('secrets and hashes', () => {
  it('hashes the UTF-8 bytes of the secret with SHA-256, lowercase hex', () => {
    expect(hashSecret('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('matches against each of several hashes, for rotation', () => {
    const hashes = [hashSecret('old-secret'), hashSecret('new-secret')];

    expect(matchSecret(hashes, 'old-secret')).toBe(true);
    expect(matchSecret(hashes, 'new-secret')).toBe(true);
    expect(matchSecret(hashes, 'other-secret')).toBe(false);
    expect(matchSecret(hashes, '')).toBe(false);
  });

  it('never matches without hashes, not even the empty secret', () => {
    expect(matchSecret(undefined, '')).toBe(false);
    expect(matchSecret([], '')).toBe(false);
    expect(matchSecret(undefined, 'anything')).toBe(false);
  });

  it('compares in constant time whatever the lengths, and only equal strings are equal', () => {
    expect(safeEqual('token', 'token')).toBe(true);
    expect(safeEqual('token', 'token-longer')).toBe(false);
    expect(safeEqual('', 'token')).toBe(false);
    expect(safeEqual('a'.repeat(1000), 'a')).toBe(false);
    expect(matchSecret([hashSecret('short')], 'a much longer secret than the configured one')).toBe(false);
  });

  it('generates 32 random bytes as base64url without padding', () => {
    const secret = generateSecret();

    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(secret, 'base64url')).toHaveLength(32);
    expect(generateSecret()).not.toBe(secret);
    expect(isUsableSecret(secret)).toBe(true);
    expect(isUsableSecret('with space')).toBe(false);
    expect(isUsableSecret('')).toBe(false);
  });
});

describe('scripts/hash-client-secret.ts', () => {
  const run = (input: string) =>
    spawnSync(process.execPath, [join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'scripts/hash-client-secret.ts'], {
      input,
      encoding: 'utf8',
    });

  it('prints the hash of the secret on stdin, ignoring a trailing line break', () => {
    const secret = generateSecret();
    expect(run(`${secret}\n`).stdout).toBe(`${hashSecret(secret)}\n`);
    expect(run(secret).stdout).toBe(`${hashSecret(secret)}\n`);
    expect(run('x'.repeat(32)).stdout).toBe(`${hashSecret('x'.repeat(32))}\n`);
  });

  it('refuses a secret shorter than 32 characters', () => {
    const result = run('x'.repeat(31));

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('use at least 32');
  });

  it('generates a secret and prints it with its hash when stdin is empty', () => {
    const result = run('');
    const [secret, hash, rest] = result.stdout.split('\n');

    expect(result.status).toBe(0);
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(hash).toBe(hashSecret(secret!));
    expect(rest).toBe('');
  });

  it('refuses a secret that cannot be sent in a bearer header', () => {
    const result = run('two words\n');

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('cannot be sent');
  });
});
