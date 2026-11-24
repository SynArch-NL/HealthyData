import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parse } from 'dotenv';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '..');

describe('The development configuration', () => {
  it('lets npm run dev with a copy of .env.example listen on loopback only', () => {
    const example = parse(readFileSync(join(root, '.env.example')));
    expect(example.TLS_MODE).toBe('off');
    expect(example.HOST).toBe('127.0.0.1');
  });

  it("keeps the developer's .env out of the stack's HD", () => {
    // The api service's environment block, up to the next key at the service's level.
    // A checkout on Windows can have CRLF line endings.
    const compose = readFileSync(join(root, 'docker-compose.yml'), 'utf8').replace(/\r\n/g, '\n');
    const api = /\n {2}api:\n([\s\S]*?)\n {2}[a-z-]+:\n/.exec(compose)?.[1] ?? '';
    const environment = /\n {4}environment:\n([\s\S]*?)\n {4}[a-z_]+:/.exec(api)?.[1] ?? '';
    expect(environment).toMatch(/^ {6}DOTENV_PATH: \/dev\/null$/m);
    // Nor do the passwords of .env reach it another way.
    expect(api).not.toMatch(/env_file|secrets:|CA_PROVISIONER_PASSWORD|POSTGRES_PASSWORD/);
  });
});
