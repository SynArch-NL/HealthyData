import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Vite's default esbuild transform emits no decorator metadata, so Nest's global ValidationPipe
  // would see no DTO types and validate nothing. SWC reads experimentalDecorators and
  // emitDecoratorMetadata from tsconfig.json, like the tsc production build.
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    environment: 'node',
    globals: true,
    setupFiles: ['./tests/setup.ts'],
    include: ['tests/**/*.ts'],
    exclude: ['tests/setup.ts', 'tests/onedb-test-db.ts', 'tests/**/*.helper.ts'],
    // The suites share one database, so files run one at a time. Each file still gets a fork of its
    // own (isolate, the default), so module mocks such as vi.mock('pg') stay within their file.
    fileParallelism: false,
    maxWorkers: 1,
    pool: 'forks',
  },
});
