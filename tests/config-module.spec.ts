import { readdirSync, readFileSync } from 'node:fs';

import { Test } from '@nestjs/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AppModule } from '../src/app.module';
import { APP_CONFIG } from '../src/config/config.constants';
import { ConfigModule } from '../src/config/config.module';
import { parseEnv } from '../src/config/env.schema';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import { configureOneDbTestEnv } from './onedb-test-db';

// HD parses its environment once: `src/main.ts` parses it for the HTTP adapter and hands the result
// to `AppModule.forRoot(config)` (#143).

vi.mock('../src/config/env.schema', async (actual) => {
  const module = await actual<typeof import('../src/config/env.schema')>();
  return { ...module, parseEnv: vi.fn(module.parseEnv) };
});

afterEach(() => {
  vi.mocked(parseEnv).mockClear();
});

describe('the configuration module', () => {
  it('provides a configuration it is given, without parsing the environment again', async () => {
    configureOneDbTestEnv();
    const config = parseEnv(process.env);
    vi.mocked(parseEnv).mockClear();

    const module = await Test.createTestingModule({
      imports: [AppModule.forRoot(config)],
    }).compile();
    expect(module.get(APP_CONFIG)).toBe(config);
    expect(module.get(DatabaseService)).toBeInstanceOf(DatabaseService);
    expect(parseEnv).not.toHaveBeenCalled();
    await module.close();
  });

  it('parses the environment once without one', async () => {
    configureOneDbTestEnv();
    const module = await Test.createTestingModule({ imports: [ConfigModule.forRoot()] }).compile();
    expect(module.get(APP_CONFIG)).toMatchObject({ NODE_ENV: 'test' });
    expect(parseEnv).toHaveBeenCalledTimes(1);
    await module.close();
  });
});

describe('the parsing of the environment', () => {
  // Without it, a `forRoot()` in main.ts would parse the environment a second time, and every test
  // would still pass: none starts main.ts.
  it('happens in main.ts, which hands the result to the module, and in the module only without it', () => {
    const callers = readdirSync('src', { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts'))
      .filter((file) => /(?<!function )\bparseEnv\(/.test(readFileSync(`src/${file}`, 'utf8')))
      .map((file) => file.replaceAll('\\', '/'))
      .sort();
    expect(callers).toEqual(['config/config.module.ts', 'main.ts']);
    expect(readFileSync('src/main.ts', 'utf8')).toMatch(/\bAppModule\.forRoot\(config\)/);
  });
});
