import {
  HttpException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { TLSSocket } from 'node:tls';
import type { PoolClient, QueryResult, QueryResultRow } from 'pg';
import { Pool, types } from 'pg';

import { currentRequestClient, type RequestClient } from '../../auth/request-context';
import { stackForLog } from '../../common/log-text';
import type { AppConfig } from '../../validation/env.schema';
import { type FileWatch, watchFiles } from '../files/watch-files';
import { APP_CONFIG } from './database.constants';
import {
  type DbSslMode,
  loadPgSslMaterial,
  type PgSslMaterial,
  pgSslDigest,
  pgSslOptions,
  pgSslWatchedFiles,
} from './pg-ssl-options';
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

/** What `/health` reports about the TLS of the database connection. */
export interface DatabaseSslStatus {
  mode: DbSslMode;
  /** Expiry of the server certificate seen at the most recent TLS handshake (ISO 8601); null before one, or without TLS. */
  serverCertificateNotAfter: string | null;
  /** Expiry of the client certificate new connections present (ISO 8601); null without one. */
  clientCertificateNotAfter: string | null;
}

export interface DatabasePingStatus {
  status: 'ok';
  latencyMs: number;
  ssl: DatabaseSslStatus;
}

/** How long a new pool may take to prove it can connect before it replaces the current one. */
const POOL_PROBE_TIMEOUT_MS = 15_000;

/**
 * One pool and the TLS material its connections use. `pg` reads the certificate and key from the
 * pool's options whenever it opens a connection, so a renewed client certificate needs a new pool.
 */
interface PoolGeneration {
  readonly pool: Pool;
  readonly material: PgSslMaterial;
  /** Queries and transactions that run on this pool now. */
  inFlight: number;
  /** Replaced: no new work comes here, and the pool ends once `inFlight` reaches zero. */
  retired: boolean;
  ended: boolean;
}

export interface TransactionOptions {
  /**
   * Reads only, and all of its queries see one snapshot of the database (REPEATABLE READ): for
   * reads in several queries that must not combine two states.
   */
  readOnlySnapshot?: boolean;
}

export interface QueryExecutor {
  query<T extends QueryResultRow>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<QueryResult<T>>;
}

/**
 * HD's connection pool to PostgreSQL. With a client certificate (`DB_SSL_CERT`, `DB_SSL_KEY`) it
 * watches the files; when the sidecar or a systemd timer renews them, it creates a new pool,
 * checks that it can connect, sends new work there and ends the previous pool once the queries
 * and transactions running on it are done. A transaction keeps the pool it started on. A
 * replacement that cannot be loaded or cannot connect keeps the current pool and is logged.
 */
@Injectable()
export class DatabaseService implements OnModuleDestroy, QueryExecutor {
  private readonly logger = new Logger(DatabaseService.name);
  private active: PoolGeneration;
  private readonly retiring = new Set<PoolGeneration>();
  private readonly fileWatch: FileWatch | undefined;
  private serverCertificateNotAfter: string | null = null;
  private reloading: Promise<boolean> | undefined;
  /** Content of the last replacement that failed to load; tried again only when the files change. */
  private failedDigest: string | undefined;
  /** Content of the last replacement that loaded but could not connect, so the error is logged once. */
  private unconnectedDigest: string | undefined;
  private destroyed = false;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    const material = loadPgSslMaterial(config);
    this.active = this.createGeneration(material);
    if (config.DB_SSL_MODE !== 'disable') {
      this.logger.log(`PostgreSQL at ${config.DB_HOST}:${config.DB_PORT} over TLS (DB_SSL_MODE=${config.DB_SSL_MODE})${describeClientCertificate(material)}`);
    }

    const files = pgSslWatchedFiles(config);
    if (files.length > 0) {
      this.fileWatch = watchFiles(
        files,
        () => void this.reload().catch((error: unknown) => this.logger.error(`Reloading the database TLS files failed: ${errorMessage(error)}`)),
        (message) => this.logger.warn(message),
      );
    }
  }

  async query<T extends QueryResultRow>(
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<QueryResult<T>> {
    return this.withPool((pool) => this.executeQuery<T>(pool, sql, params));
  }

  /**
   * Runs `callback` in a transaction on one pooled client. That client runs one query at a time:
   * await the executor's queries one after the other, never `Promise.all` over them. pg queues a
   * query that overlaps another and deprecates that ("Calling client.query() when the client is
   * already executing a query"); pg 9 will refuse it.
   */
  async transaction<T>(callback: (executor: QueryExecutor) => Promise<T>, options: TransactionOptions = {}): Promise<T> {
    return this.withPool((pool) => this.transactionOn(pool, callback, options));
  }

  private async transactionOn<T>(pool: Pool, callback: (executor: QueryExecutor) => Promise<T>, options: TransactionOptions = {}): Promise<T> {
    const client = await pool.connect();
    // pg emits 'error' on a checked-out client when its connection ends: between two queries, for
    // example while the SHACL worker validates, or during one, after that query has failed. pg-pool
    // listens only while the client is idle, and an 'error' event without a listener would end the
    // process; this one keeps the error, and the transaction answers 503.
    let connectionError: Error | undefined;
    let committing = false;
    const onConnectionError = (error: Error): void => {
      if (connectionError) return;
      connectionError = error;
      this.logger.error(`PostgreSQL connection of a running transaction ended${describeSqlState(error)}`, stackForLog(error));
    };
    client.on('error', onConnectionError);
    const executor: QueryExecutor = {
      query: <T extends QueryResultRow>(
        sql: string,
        params: readonly unknown[] = [],
      ): Promise<QueryResult<T>> => this.executeQuery<T>(client, sql, params),
    };

    try {
      await client.query(options.readOnlySnapshot ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN');

      const requestClient = currentRequestClient();
      if (requestClient) {
        await client.query(ATTRIBUTION_SQL, attributionParameters(requestClient));
      }

      const result = await callback(executor);

      committing = true;
      await client.query('COMMIT');

      return result;
    } catch (error: unknown) {
      if (!connectionError) {
        // A ROLLBACK on a connection that is ending fails too; that failure is not worth a line.
        await this.rollbackQuietly(client, () => connectionError !== undefined);
      }

      // A caller's error (4xx) stays what it is; anything else on a lost connection is the database's.
      if (connectionError && !(error instanceof HttpException && error.getStatus() < 500)) {
        // executeQuery has logged an HttpException already; BEGIN, the attribution and COMMIT have not.
        if (!(error instanceof HttpException)) {
          this.logger.error(
            `PostgreSQL transaction failed on a lost connection${describeSqlState(error)}${committing ? '; whether its COMMIT took effect is unknown' : ''}`,
            stackForLog(error),
          );
        }
        throw new ServiceUnavailableException('Database connection lost');
      }

      if (error instanceof HttpException) {
        throw error;
      }

      const sqlState = extractSqlState(error);

      this.logger.error(
        `PostgreSQL transaction failed${sqlState ? ` (SQLSTATE ${sqlState})` : ''}`,
        stackForLog(error),
      );

      throw new InternalServerErrorException('Database transaction failed');
    } finally {
      // With an error, pg-pool removes the client instead of keeping it for the next transaction.
      client.release(connectionError);
      client.off('error', onConnectionError);
    }
  }

  async ping(): Promise<DatabasePingStatus> {
    const startedAt = Date.now();

    try {
      await this.withPool((pool) => pool.query('select 1 as healthy'));

      return {
        status: 'ok',
        latencyMs: Date.now() - startedAt,
        ssl: this.sslStatus(),
      };
    } catch (error: unknown) {
      const sqlState = extractSqlState(error);

      this.logger.error(
        `PostgreSQL ping failed${sqlState ? ` (SQLSTATE ${sqlState})` : ''}`,
        stackForLog(error),
      );

      throw new ServiceUnavailableException('Database is unavailable');
    }
  }

  sslStatus(): DatabaseSslStatus {
    const clientCertificate = this.active.material.clientCertificate;

    return {
      mode: this.config.DB_SSL_MODE,
      serverCertificateNotAfter: this.serverCertificateNotAfter,
      clientCertificateNotAfter: clientCertificate ? clientCertificate.notAfter.toISOString() : null,
    };
  }

  /**
   * Loads the TLS files again and, when their content has changed, moves new work to a new pool
   * that has connected once. Returns whether the pool was replaced. Unchanged files, and a
   * replacement that already failed to load, cost a hash of the files and nothing more; one that
   * failed to connect is tried again on the next check.
   */
  reload(): Promise<boolean> {
    this.reloading ??= this.replacePool().finally(() => {
      this.reloading = undefined;
    });
    return this.reloading;
  }

  async onModuleDestroy(): Promise<void> {
    this.destroyed = true;
    this.fileWatch?.close();
    await this.reloading?.catch(() => undefined);

    const generations = [this.active, ...this.retiring];
    this.retiring.clear();
    await Promise.all(generations.map((generation) => this.endPool(generation)));
  }

  private async replacePool(): Promise<boolean> {
    const current = this.active;
    const digest = pgSslDigest(this.config);
    if (this.destroyed || digest === current.material.digest || digest === this.failedDigest) {
      return false;
    }

    let material: PgSslMaterial;
    try {
      material = loadPgSslMaterial(this.config);
    } catch (error: unknown) {
      this.failedDigest = digest;
      this.logger.error(`Cannot load the replaced database TLS files; keeping the current pool${describeClientCertificate(current.material)}: ${errorMessage(error)}`);
      return false;
    }
    if (material.digest === current.material.digest) {
      this.failedDigest = undefined;
      return false;
    }

    const next = this.createGeneration(material);
    try {
      await withTimeout(next.pool.query('select 1 as healthy'), POOL_PROBE_TIMEOUT_MS, 'connecting with the new TLS files timed out');
    } catch (error: unknown) {
      void this.endPool(next);
      // The files themselves are fine, so the cause may pass (PostgreSQL restarting): try again on
      // every check, but report it once.
      if (this.unconnectedDigest !== material.digest) {
        this.unconnectedDigest = material.digest;
        this.logger.error(`Cannot connect with the replaced database TLS files${describeClientCertificate(material)}; keeping the current pool and trying again: ${errorMessage(error)}`);
      }
      return false;
    }

    if (this.destroyed) {
      await this.endPool(next);
      return false;
    }

    this.failedDigest = undefined;
    this.unconnectedDigest = undefined;
    this.active = next;
    this.retire(current);
    this.logger.log(`New database connections use the renewed TLS files${describeClientCertificate(material)}; the previous pool ends once its ${current.inFlight} running operation(s) are done`);
    return true;
  }

  private createGeneration(material: PgSslMaterial): PoolGeneration {
    const pool = new Pool({
      host: this.config.DB_HOST,
      port: this.config.DB_PORT,
      database: this.config.DB_NAME,
      user: this.config.DB_USER,
      password: this.config.DB_PASSWORD,
      max: this.config.DB_POOL_MAX,
      idleTimeoutMillis: this.config.DB_IDLE_TIMEOUT_MS,
      ssl: pgSslOptions(this.config, material),
      types: { getTypeParser: readTimestampsAsText },
    });

    pool.on('error', (error: Error) => {
      this.logger.error('Unexpected PostgreSQL pool error', stackForLog(error));
    });
    pool.on('connect', (client: PoolClient) => this.recordServerCertificate(client));

    return { pool, material, inFlight: 0, retired: false, ended: false };
  }

  /** Runs work on the current pool and keeps a replaced pool open until the work is done. */
  private async withPool<T>(work: (pool: Pool) => Promise<T>): Promise<T> {
    const generation = this.active;
    generation.inFlight += 1;

    try {
      return await work(generation.pool);
    } finally {
      generation.inFlight -= 1;
      if (generation.retired && generation.inFlight === 0) {
        void this.endPool(generation);
      }
    }
  }

  private retire(generation: PoolGeneration): void {
    generation.retired = true;
    if (generation.inFlight === 0) {
      void this.endPool(generation);
    } else {
      this.retiring.add(generation);
    }
  }

  private async endPool(generation: PoolGeneration): Promise<void> {
    this.retiring.delete(generation);
    if (generation.ended) {
      return;
    }
    generation.ended = true;

    try {
      await generation.pool.end();
    } catch (error: unknown) {
      this.logger.warn(`Ending a database pool failed: ${errorMessage(error)}`);
    }
  }

  /** The expiry of PostgreSQL's certificate, from the handshake of a new connection. */
  private recordServerCertificate(client: PoolClient): void {
    const stream: unknown = (client as { connection?: { stream?: unknown } }).connection?.stream;
    if (!isTlsSocket(stream)) {
      return;
    }

    const validTo = stream.getPeerCertificate().valid_to;
    if (validTo) {
      this.serverCertificateNotAfter = new Date(validTo).toISOString();
    }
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
        stackForLog(error),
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

  private async rollbackQuietly(client: PoolClient, connectionLost: () => boolean = () => false): Promise<void> {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError: unknown) {
      if (connectionLost()) {
        return;
      }

      const sqlState = extractSqlState(rollbackError);

      this.logger.error(
        `PostgreSQL rollback failed${sqlState ? ` (SQLSTATE ${sqlState})` : ''}`,
        rollbackError instanceof Error ? rollbackError.stack : undefined,
      );
    }
  }
}

/** PostgreSQL's type OIDs of `date` and `timestamp without time zone`. */
const DATE_OID = 1082;
const TIMESTAMP_OID = 1114;

/**
 * Reads `date` and `timestamp` as PostgreSQL's text. node-postgres would build a `Date` in the
 * process's local time, which moves an instant in a daylight-saving gap, maps the years 0 to 99 to
 * 1900 to 1999, and loses the microseconds. Every other type keeps node-postgres's parser.
 */
const readTimestampsAsText = ((oid: number, format?: 'text' | 'binary') =>
  oid === DATE_OID || oid === TIMESTAMP_OID ? (value: string) => value : types.getTypeParser(oid, format as 'text')) as typeof types.getTypeParser;

function describeClientCertificate(material: PgSslMaterial): string {
  const certificate = material.clientCertificate;
  return certificate
    ? `, client certificate ${certificate.subject} valid until ${certificate.notAfter.toISOString()} (${certificate.fingerprint})`
    : '';
}

function isTlsSocket(stream: unknown): stream is Pick<TLSSocket, 'getPeerCertificate'> {
  return typeof (stream as Partial<TLSSocket> | undefined)?.getPeerCertificate === 'function';
}

function describeSqlState(error: unknown): string {
  const sqlState = extractSqlState(error);
  return sqlState ? ` (SQLSTATE ${sqlState})` : '';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
        timer.unref();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
