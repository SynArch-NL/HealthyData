import { describe, expect, it } from 'vitest';
import type { Pool } from 'pg';

import { DatabaseService } from '../../src/infrastructure/db/database.service';
import { parseEnv } from '../../src/validation/env.schema';

// node-postgres would build a Date from a timestamp in the process's local time: an instant in a
// daylight-saving gap moves an hour, the years 0 to 99 become 1900 to 1999, microseconds are lost.
describe('The type parsers of the database pool', () => {
  const service = new DatabaseService(
    parseEnv({
      DB_HOST: 'test',
      DB_NAME: 'test',
      DB_USER: 'test',
      DB_SSL_MODE: 'disable',
      NODE_ENV: 'test',
      TLS_MODE: 'off',
      AUTH_DISABLED: 'true',
    }),
  );
  const pool = (
    service as unknown as {
      active: {
        pool: Pool & {
          options: {
            types: { getTypeParser: (oid: number, format?: string) => (value: string) => unknown };
          };
        };
      };
    }
  ).active.pool;
  const parse = (oid: number, text: string) => pool.options.types.getTypeParser(oid, 'text')(text);

  it('reads date and timestamp without time zone as PostgreSQL wrote them', () => {
    expect(parse(1114, '0001-01-01 00:00:00')).toBe('0001-01-01 00:00:00');
    expect(parse(1114, '2026-03-29 02:30:00.123456')).toBe('2026-03-29 02:30:00.123456');
    expect(parse(1082, '0099-12-31')).toBe('0099-12-31');
  });

  it("keeps node-postgres's parsers for the other types", () => {
    expect(parse(16, 't')).toBe(true);
    expect(parse(23, '42')).toBe(42);
    expect(parse(1184, '2026-03-29 02:30:00+00')).toBeInstanceOf(Date);
  });
});
