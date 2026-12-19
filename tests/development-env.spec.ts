import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';

import { describe, expect, it } from 'vitest';

const root = join(__dirname, '..');

describe('The development configuration', () => {
  it('lets npm run dev with a copy of .env.example listen on loopback only', () => {
    // Node's own parser, as `--env-file` reads the file.
    const example = parseEnv(readFileSync(join(root, '.env.example'), 'utf8'));
    expect(example.TLS_MODE).toBe('off');
    expect(example.HOST).toBe('127.0.0.1');
    // Without NODE_ENV HD runs as production and refuses TLS_MODE=off (ADR 0011).
    expect(example.NODE_ENV).toBe('development');
  });

  it('loads .env only in npm run dev, which needs one, and npm run seed (ADR 0011)', () => {
    const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    // Node 22's watch mode cannot watch an env file that is missing and crashes, so npm run dev
    // needs its .env (`--env-file`, which names the missing file); the seed loads one if it exists.
    expect(scripts.dev).toMatch(/^node --env-file=\.env --watch /);
    expect(scripts.seed).toMatch(/^node --env-file-if-exists=\.env /);
    const loading = Object.entries(scripts)
      .filter(([, command]) => /--env-file|dotenv/.test(command))
      .map(([name]) => name);
    expect(loading.sort()).toEqual(['dev', 'seed']);
    expect(scripts.start).toBe('node dist/src/main.js');
  });

  it('has no loader of an env file in src/ or scripts/ (ADR 0011)', () => {
    // npm start, the reference image and HD's scripts read their environment only: neither dotenv
    // nor Node's own loader, which needs no package.
    const sources = (dir: string): string[] =>
      readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' })
        .filter((name) => /\.m?ts$/.test(name))
        .map((name) => join(dir, name));
    const loading = [...sources('src'), ...sources('scripts')].filter((file) =>
      /loadEnvFile|dotenv|--env-file/.test(readFileSync(join(root, file), 'utf8')),
    );
    expect(loading).toEqual([]);
  });

  it("keeps the developer's .env out of the stack's HD and its tools", () => {
    // A service's block, up to the next key at the service's level.
    // A checkout on Windows can have CRLF line endings.
    const compose = readFileSync(join(root, 'docker-compose.yml'), 'utf8').replace(/\r\n/g, '\n');
    const service = (name: string) =>
      new RegExp(`\\n {2}${name}:\\n([\\s\\S]*?)\\n {2}[a-z-]+:\\n`).exec(compose)?.[1] ?? '';
    const api = service('api');
    const tools = service('tools');
    // The api's environment block, which tools takes over.
    const environment =
      /\n {4}environment: &hd-environment\n([\s\S]*?)\n {4}[a-z_]+:/.exec(api)?.[1] ?? '';
    // HD loads no .env of its own (ADR 0011), so the block needs no setting to stop it.
    expect(environment).not.toMatch(/DOTENV/);
    expect(environment).not.toMatch(/NODE_ENV/);
    expect(tools).toMatch(/^ {4}environment:\n {6}<<: \*hd-environment$/m);
    for (const block of [api, tools]) {
      // The image holds no .env, and the repository is not mounted, so no .env reaches it that way:
      // no bind mount of a relative path, quoted or not, and none in the long form.
      expect(block).not.toMatch(/^ {6}- ["']?\.{1,2}[/:]/m);
      expect(block).not.toMatch(/type: ["']?bind/);
      // Nor do the passwords of .env reach it another way.
      expect(block).not.toMatch(/env_file|secrets:|CA_PROVISIONER_PASSWORD|POSTGRES_PASSWORD/);
    }
  });

  it("lets only what the image's build needs into its context", () => {
    // `tools` is the build stage, so whatever reaches the context is in its image: .env, .pki/ with
    // the development client's key, .git. .dockerignore leaves out everything and lets in a list.
    const rules = readFileSync(join(root, '.dockerignore'), 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== '' && !line.startsWith('#'));
    expect(rules).toEqual([
      '*',
      '!package.json',
      '!package-lock.json',
      '!tsconfig.json',
      '!tsconfig.build.json',
      '!src/',
      '!scripts/',
      '!sql/',
    ]);
  });
});
