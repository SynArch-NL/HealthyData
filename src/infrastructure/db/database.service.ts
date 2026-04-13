import {
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { QueryResult, QueryResultRow } from 'pg';
import { Pool } from 'pg';

import type { AppConfig } from '../../validation/env.schema';
import { APP_CONFIG } from './database.constants';
import { extractSqlState } from './sql-state.util';

export interface DatabasePingStatus {
  status: 'ok';
  latencyMs: number;
}

@Injectable()
export class DatabaseService implements OnModuleDestroy {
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
    try {
      return await this.pool.query<T>(sql, [...params]);
    } catch (error: unknown) {
      const sqlState = extractSqlState(error);

      this.logger.error(
        `PostgreSQL query failed${sqlState ? ` (SQLSTATE ${sqlState})` : ''}: ${sql}`,
        error instanceof Error ? error.stack : undefined,
      );

      throw new InternalServerErrorException('Database query failed');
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
}

