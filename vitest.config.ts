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
    fileParallelism: false,
    maxWorkers: 1,
    minWorkers: 1,
    pool: 'forks',
    poolOptions: {
      forks: {
        singleFork: true,
      },
    },
  },
});
