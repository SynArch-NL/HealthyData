// An .mts file, so Vite loads this config as the ES module it is: as a .ts file in this CommonJS
// package it draws a warning from Vite 8, whose native config loader would read it as CommonJS.
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Nest's global ValidationPipe finds DTO types through decorator metadata. SWC emits it from
  // experimentalDecorators and emitDecoratorMetadata in tsconfig.json, like the tsc production
  // build, and replaces Vite's own transform (Vite 7's esbuild emitted no metadata at all).
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    environment: 'node',
    setupFiles: ['./tests/setup.ts'],
    include: ['tests/**/*.ts'],
    exclude: [
      'tests/setup.ts',
      'tests/onedb-test-db.ts',
      'tests/**/*.helper.ts',
      'tests/**/*.d.ts',
    ],
    // The suites share one database, so files run one at a time. Each file still gets a fork of its
    // own (isolate, the default), so module mocks such as vi.mock('pg') stay within their file.
    fileParallelism: false,
    maxWorkers: 1,
    pool: 'forks',
    // No cache of transformed files between runs: its key leaves out tsconfig.json, which SWC reads,
    // so a warm cache could keep decorator metadata that a changed tsconfig.json no longer emits.
    fsModuleCache: false,
  },
});
