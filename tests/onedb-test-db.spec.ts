import { describe, expect, it, vi } from 'vitest';

import { ensureOneDbTestDatabaseReadiness } from './onedb-test-db';

describe('OneDB test DB readiness helper', () => {
  it('reports the database as available when bootstrap succeeds', async () => {
    await expect(ensureOneDbTestDatabaseReadiness(vi.fn().mockResolvedValue(undefined))).resolves.toEqual({
      available: true,
    });
  });

  it('returns a skip reason when PostgreSQL bootstrap is unavailable', async () => {
    await expect(
      ensureOneDbTestDatabaseReadiness(vi.fn().mockRejectedValue(new Error('connect ECONNREFUSED 127.0.0.1:5432'))),
    ).resolves.toEqual({
      available: false,
      reason: 'Skipping OneDB PostgreSQL e2e bootstrap: connect ECONNREFUSED 127.0.0.1:5432',
    });
  });
});
