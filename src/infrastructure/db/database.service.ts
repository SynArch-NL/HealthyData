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

import type { AppConfig } from '../../validation/env.schema';
import { APP_CONFIG } from './database.constants';
import { extractSqlState } from './sql-state.util';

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
