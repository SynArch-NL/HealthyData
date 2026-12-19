import { EventEmitter } from 'node:events';

import { BadRequestException, Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { asHttpError, toHttpErrorSummary } from '../../src/common/errors/http-error.util';
import { parseEnv } from '../../src/config/env.schema';
import { InvalidValueError } from '../../src/domain/invalid-value.error';
import { normalizeAndValidateAbsoluteIri } from '../../src/domain/lexical/uri';
import { DatabaseService } from '../../src/infrastructure/db/database.service';

// The domain refuses a value with InvalidValueError, not with Nest's exceptions (#143). HD answers it
// as the 400 that the API used to throw: the same status, message and payload.

afterEach(() => vi.restoreAllMocks());

describe("the domain's refusal of a value", () => {
  it('is a 400 with the same response as the BadRequestException it replaces', () => {
    const refusal = new InvalidValueError('object.value must not be empty');
    const answered = asHttpError(refusal);
    expect(answered).toBeInstanceOf(BadRequestException);
    expect((answered as BadRequestException).getResponse()).toEqual(
      new BadRequestException('object.value must not be empty').getResponse(),
    );
    const other = new Error('a fault of HD');
    expect(asHttpError(other)).toBe(other);
  });

  it('is the caller’s error in a batch item, not HD’s', () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    let refusal: unknown;
    try {
      normalizeAndValidateAbsoluteIri('relative/path', 'IRIs');
    } catch (caught) {
      refusal = caught;
    }
    expect(refusal).toBeInstanceOf(InvalidValueError);
    expect(toHttpErrorSummary(refusal, 'Unexpected batch processing error')).toEqual({
      statusCode: 400,
      message: expect.stringMatching(/^IRIs must be an absolute IRI/),
    });
    expect(error).not.toHaveBeenCalled();
  });

  it('rolls a transaction back and is answered as 400, not as a failed transaction', async () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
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
    const queries: string[] = [];
    const client = Object.assign(new EventEmitter(), {
      query: async (sql: string) => {
        queries.push(sql);
        return { rows: [], rowCount: 0 };
      },
      release: vi.fn(),
    });
    (service as unknown as { active: { pool: { connect: unknown } } }).active.pool.connect =
      async () => client;

    await expect(
      service.transaction(async () => {
        throw new InvalidValueError('literal datatypes must be an absolute IRI');
      }),
    ).rejects.toEqual(new BadRequestException('literal datatypes must be an absolute IRI'));
    expect(queries).toContain('ROLLBACK');
    expect(error).not.toHaveBeenCalled();
  });
});
