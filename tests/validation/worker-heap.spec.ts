import { describe, expect, it } from 'vitest';

import type { DatabaseService } from '../../src/infrastructure/db/database.service';
import type { CoreDatasetRepository } from '../../src/validation/shacl/core-dataset';
import { CoreValidationService } from '../../src/validation/shacl/core-validation.service';
import { configurationWarnings, parseEnv, workerHeapHolds } from '../../src/validation/env.schema';

const base = {
  DB_HOST: 'localhost',
  DB_NAME: 'onedb',
  DB_USER: 'onedb',
  DB_SSL_MODE: 'disable',
  NODE_ENV: 'test',
  TLS_MODE: 'off',
  AUTH_DISABLED: 'true',
};

describe('heap of the SHACL validation worker', () => {
  // #151: the smaller of 1 and 2 GB that holds a full validation at the default triple limit.
  it('defaults to 1024 MB and accepts a larger heap for larger datasets', () => {
    expect(parseEnv(base).SHACL_WORKER_MAX_OLD_GENERATION_MB).toBe(1024);
    expect(
      parseEnv({ ...base, SHACL_WORKER_MAX_OLD_GENERATION_MB: '2048' })
        .SHACL_WORKER_MAX_OLD_GENERATION_MB,
    ).toBe(2048);
  });

  // #151: measured, a full validation takes about 58 MiB plus 3.1 KiB per triple; the warning keeps
  // a margin of 25%.
  it('warns at start when the triple limit is more than the heap holds with a margin', () => {
    expect(workerHeapHolds(1024)).toBe(254_400);
    expect(workerHeapHolds(2048)).toBe(525_760);
    const heapWarnings = (env: Record<string, string>) =>
      configurationWarnings(parseEnv({ ...base, ...env })).filter((warning) =>
        warning.startsWith('SHACL_MAX_DATA_TRIPLES='),
      );

    expect(heapWarnings({})).toEqual([]);
    expect(heapWarnings({ SHACL_WORKER_MAX_OLD_GENERATION_MB: '512' })).toEqual([
      'SHACL_MAX_DATA_TRIPLES=250000 is more than a worker heap of 512 MiB holds with a margin (about 118720 triples): a full validation of a store that size can run out of the heap. Set SHACL_WORKER_MAX_OLD_GENERATION_MB to at least 1008, or lower SHACL_MAX_DATA_TRIPLES.',
    ]);
    expect(
      heapWarnings({
        SHACL_WORKER_MAX_OLD_GENERATION_MB: '1008',
        SHACL_MAX_DATA_TRIPLES: '250000',
      }),
    ).toEqual([]);
    expect(heapWarnings({ SHACL_MAX_DATA_TRIPLES: '254401' })).toHaveLength(1);
    // Above what the largest heap holds, only a lower limit helps.
    expect(workerHeapHolds(65536)).toBe(17_350_080);
    expect(
      heapWarnings({
        SHACL_MAX_DATA_TRIPLES: '17350080',
        SHACL_WORKER_MAX_OLD_GENERATION_MB: '65536',
      }),
    ).toEqual([]);
    expect(heapWarnings({ SHACL_MAX_DATA_TRIPLES: '20000000' })[0]).toMatch(
      /run out of the heap\. Lower SHACL_MAX_DATA_TRIPLES\.$/,
    );
    expect(heapWarnings({ SHACL_MAX_DATA_TRIPLES: '17000000' })[0]).toMatch(
      /Set SHACL_WORKER_MAX_OLD_GENERATION_MB to at least 64215, or lower/,
    );
    expect(
      heapWarnings({ SHACL_WORKER_MAX_OLD_GENERATION_MB: '512', SHACL_MAX_DATA_TRIPLES: '100000' }),
    ).toEqual([]);
  });

  it('refuses a heap that is too small to validate anything', () => {
    expect(() => parseEnv({ ...base, SHACL_WORKER_MAX_OLD_GENERATION_MB: '32' })).toThrow(
      'SHACL_WORKER_MAX_OLD_GENERATION_MB',
    );
  });

  it('reports the heap among the validation limits', () => {
    const config = parseEnv({ ...base, SHACL_WORKER_MAX_OLD_GENERATION_MB: '1024' });
    const service = new CoreValidationService(
      {} as CoreDatasetRepository,
      {} as DatabaseService,
      config,
    );
    expect(service.capabilities().limits).toEqual({
      mutationTimeoutMs: 30000,
      auditTimeoutMs: 300000,
      maxDataTriples: 250000,
      maxReportResults: 1000,
      workerMaxOldGenerationMb: 1024,
    });
  });
});
