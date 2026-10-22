import {
  HttpException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { PoolClient, QueryResult, QueryResultRow } from 'pg';
import { Pool } from 'pg';

import { currentRequestClient, type RequestClient } from '../../auth/request-context';
import type { AppConfig } from '../../validation/env.schema';
import { APP_CONFIG } from './database.constants';
import { extractSqlState } from './sql-state.util';

/**
 * Names the request's client and end user in the transaction (ADR 0001, decision 4), for triggers,
 * logs and `pg_stat_activity`. `true` makes each setting local to the transaction, so a pooled
 * connection carries nothing over to the next one.
 */
const ATTRIBUTION_SQL =
  "SELECT set_config('hd.client', $1, true), set_config('hd.on_behalf_of', $2, true), set_config('application_name', $3, true)";
/** PostgreSQL truncates application_name to NAMEDATALEN - 1 bytes. */
const APPLICATION_NAME_MAX_LENGTH = 63;

export function attributionParameters(client: RequestClient): [string, string, string] {
  return [client.id, client.onBehalfOf ?? '', `hd:${client.id}`.slice(0, APPLICATION_NAME_MAX_LENGTH)];
}

export interface DatabasePingStatus {
  status: 'ok';
  latencyMs: number;
}

export interface QueryExecutor {
  query<T extends QueryResultRow>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<QueryResult<T>>;
}

@Injectable()
export class DatabaseService implements OnModuleDestroy, QueryExecutor {
  private readonly logger = new Logger(DatabaseService.name);
  private readonly pool: Pool;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    this.pool = new Pool({
      host: config.DB_HOST,
      port: config.DB_PORT,
      database: config.DB_NAME,
      user: config.DB_USER,
      password: config.DB_PASSWORD,
      max: config.DB_POOL_MAX,
      idleTimeoutMillis: config.DB_IDLE_TIMEOUT_MS,
      ssl: config.DB_SSL ? { rejectUnauthorized: false } : false,
    });

    this.pool.on('error', (error: Error) => {
      this.logger.error('Unexpected PostgreSQL pool error', error.stack);
    });
  }

  async query<T extends QueryResultRow>(
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<QueryResult<T>> {
    return this.executeQuery<T>(this.pool, sql, params);
  }

  /**
   * Runs `callback` in a transaction on one pooled client. That client runs one query at a time:
   * await the executor's queries one after the other, never `Promise.all` over them. pg queues a
   * query that overlaps another and deprecates that ("Calling client.query() when the client is
   * already executing a query"); pg 9 will refuse it.
   */
  async transaction<T>(callback: (executor: QueryExecutor) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    const executor: QueryExecutor = {
      query: <T extends QueryResultRow>(
        sql: string,
        params: readonly unknown[] = [],
      ): Promise<QueryResult<T>> => this.executeQuery<T>(client, sql, params),
    };

    try {
      await client.query('BEGIN');

      const requestClient = currentRequestClient();
      if (requestClient) {
        await client.query(ATTRIBUTION_SQL, attributionParameters(requestClient));
      }

      const result = await callback(executor);

      await client.query('COMMIT');

      return result;
    } catch (error: unknown) {
      await this.rollbackQuietly(client);

      if (error instanceof HttpException) {
        throw error;
      }

      const sqlState = extractSqlState(error);

      this.logger.error(
        `PostgreSQL transaction failed${sqlState ? ` (SQLSTATE ${sqlState})` : ''}`,
        error instanceof Error ? error.stack : undefined,
      );

      throw new InternalServerErrorException('Database transaction failed');
    } finally {
      client.release();
    }
  }

  async ping(): Promise<DatabasePingStatus> {
    const startedAt = Date.now();

    try {
      await this.pool.query('select 1 as healthy');

      return {
        status: 'ok',
        latencyMs: Date.now() - startedAt,
      };
    } catch (error: unknown) {
      const sqlState = extractSqlState(error);

      this.logger.error(
        `PostgreSQL ping failed${sqlState ? ` (SQLSTATE ${sqlState})` : ''}`,
        error instanceof Error ? error.stack : undefined,
      );

      throw new ServiceUnavailableException('Database is unavailable');
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }

  private async executeQuery<T extends QueryResultRow>(
    executor: Pool | PoolClient,
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<QueryResult<T>> {
    try {
      return await executor.query<T>(sql, [...params]);
    } catch (error: unknown) {
      const sqlState = extractSqlState(error);
      const constraint =
        typeof error === 'object' && error !== null && 'constraint' in error
          ? (error as { constraint?: unknown }).constraint
          : undefined;

      this.logger.error(
        `PostgreSQL query failed${sqlState ? ` (SQLSTATE ${sqlState})` : ''}: ${sql}`,
        error instanceof Error ? error.stack : undefined,
      );

      const wrappedError = new InternalServerErrorException('Database query failed');
      (wrappedError as { cause?: unknown }).cause = error;

      if (sqlState) {
        (wrappedError as { code?: string }).code = sqlState;
      }

      if (typeof constraint === 'string') {
        (wrappedError as { constraint?: string }).constraint = constraint;
      }

      throw wrappedError;
    }
  }

  private async rollbackQuietly(client: PoolClient): Promise<void> {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError: unknown) {
      const sqlState = extractSqlState(rollbackError);

      this.logger.error(
        `PostgreSQL rollback failed${sqlState ? ` (SQLSTATE ${sqlState})` : ''}`,
        rollbackError instanceof Error ? rollbackError.stack : undefined,
      );
    }
  }
}
