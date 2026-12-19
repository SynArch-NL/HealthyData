import { describe, expect, it } from 'vitest';

import type { DatabaseService } from '../../src/infrastructure/db/database.service';
import type { CoreDatasetRepository } from '../../src/validation/shacl/core-dataset';
import { CoreValidationService } from '../../src/validation/shacl/core-validation.service';
import { parseEnv } from '../../src/validation/env.schema';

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
  it('defaults to 512 MB and accepts a larger heap for larger datasets', () => {
    expect(parseEnv(base).SHACL_WORKER_MAX_OLD_GENERATION_MB).toBe(512);
    expect(
      parseEnv({ ...base, SHACL_WORKER_MAX_OLD_GENERATION_MB: '2048' })
        .SHACL_WORKER_MAX_OLD_GENERATION_MB,
    ).toBe(2048);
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
