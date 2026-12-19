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

import { currentRequestClient, type RequestClient } from '../../common/request-context';
import { asHttpError } from '../../common/errors/http-error.util';
import { stackForLog } from '../../common/log-text';
import type { AppConfig, DbSslMode } from '../../config/env.schema';
import { type FileWatch, watchFiles } from '../files/watch-files';
import { APP_CONFIG } from '../../config/config.constants';
import { ExclusiveQueue } from './exclusive-queue';
import {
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
  return [
    client.id,
    client.onBehalfOf ?? '',
    `hd:${client.id}`.slice(0, APPLICATION_NAME_MAX_LENGTH),
  ];
}

/** What `/health` reports about the TLS of the database connection. */
export interface DatabaseSslStatus {
  mode: DbSslMode;
  /**
   * Expiry of the server certificate seen at the most recent TLS handshake (ISO 8601); null before
   * one, or without TLS.
   */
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
 * TCP keepalive on HD's connections, so that a connection that goes silent without being closed is
 * noticed by the operating system's probes after this idle time, not after its default of hours.
 */
const KEEPALIVE_INITIAL_DELAY_MS = 10_000;

/**
 * How much longer than `statement_timeout` HD waits for the reply to a statement before it ends the
 * connection itself. PostgreSQL cancels a statement that runs too long and answers; this limit is
 * for a reply that never comes. A server or proxy that keeps the connection open without answering
 * acknowledges HD's data and keepalive probes, so TCP never gives up on it; a host that has gone
 * while HD's data is unacknowledged, TCP gives up on only after minutes.
 */
const REPLY_GRACE_MS = 5_000;

/**
 * PostgreSQL's largest value for a time setting in milliseconds, such as
 * idle_in_transaction_session_timeout.
 */
const MAX_SETTING_MS = 2_147_483_647;

/** Bounds the wait for the lock that follows it to the rest of the caller's time limit. */
const LOCK_TIMEOUT_SQL = "SELECT set_config('lock_timeout', $1, true)";
/**
 * After the lock: the database's or role's own lock_timeout again, for the rest of the transaction.
 */
const RESET_LOCK_TIMEOUT_SQL = 'SET LOCAL lock_timeout TO DEFAULT';
/** pg-pool's error when no pooled connection becomes free within connectionTimeoutMillis. */
const POOL_WAIT_TIMEOUT = 'timeout exceeded when trying to connect';

/** PostgreSQL's SQLSTATEs of a cancelled statement and of a lock wait that ran out of time. */
const QUERY_CANCELED = '57014';
const LOCK_NOT_AVAILABLE = '55P03';

/**
 * One pool and the TLS material its connections use. `pg` reads the certificate and key from the
 * pool's options whenever it opens a connection, so a renewed client certificate needs a new pool.
 */
interface PoolGeneration {
  readonly pool: Pool;
  /** One connection of its own for `/health`, so that a busy pool does not hold up the check. */
  readonly healthPool: Pool;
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
  /**
   * Content of the last replacement that failed to load; tried again only when the files change.
   */
  private failedDigest: string | undefined;
  /**
   * Content of the last replacement that loaded but could not connect, so the error is logged once.
   */
  private unconnectedDigest: string | undefined;
  private destroyed = false;
  /** Transactions that take an exclusive lock wait here, without a pooled connection. */
  private readonly exclusive = new ExclusiveQueue();

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    const material = loadPgSslMaterial(config);
    this.active = this.createGeneration(material);
    if (config.DB_SSL_MODE !== 'disable') {
      this.logger.log(
        `PostgreSQL at ${config.DB_HOST}:${config.DB_PORT} over TLS (DB_SSL_MODE=${config.DB_SSL_MODE})${describeClientCertificate(material)}`,
      );
    }

    const files = pgSslWatchedFiles(config);
    if (files.length > 0) {
      this.fileWatch = watchFiles(
        files,
        () =>
          void this.reload().catch((error: unknown) =>
            this.logger.error(`Reloading the database TLS files failed: ${errorMessage(error)}`),
          ),
        (message) => this.logger.warn(message),
      );
    }
  }

  async query<T extends QueryResultRow>(
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<QueryResult<T>> {
    return this.withPool(async (pool) => {
      const client = await this.connect(pool);
      // As pg-pool's own pool.query: a listener for the 'error' that pg emits when the connection
      // ends during the query, and a client that failed is removed from the pool.
      let failure: Error | undefined;
      let connectionLost = false;
      const onError = (error: Error): void => {
        connectionLost = true;
        failure ??= error;
      };
      client.on('error', onError);
      try {
        return await this.executeQuery<T>(client, sql, params);
      } catch (error: unknown) {
        failure ??= error instanceof Error ? error : new Error(String(error));
        // As in a transaction: an ended connection is the database's unavailability, not HD's
        // fault.
        if (connectionLost && !(error instanceof HttpException && error.getStatus() < 500)) {
          throw new ServiceUnavailableException('Database connection lost');
        }
        throw error;
      } finally {
        client.release(failure);
        client.off('error', onError);
      }
    });
  }

  /**
   * Runs `callback` in a transaction on one pooled client. That client runs one query at a time:
   * await the executor's queries one after the other, never `Promise.all` over them. pg queues a
   * query that overlaps another and deprecates that ("Calling client.query() when the client is
   * already executing a query"); pg 9 will refuse it.
   */
  async transaction<T>(
    callback: (executor: QueryExecutor) => Promise<T>,
    options: TransactionOptions = {},
  ): Promise<T> {
    return this.withPool((pool) => this.transactionOn(pool, callback, options));
  }

  /**
   * A transaction that first takes the exclusive lock `lock` (the validation lock). Callers wait
   * here in the process, one at a time and without a pooled connection, so writers that wait for
   * the lock cannot take the pool from reads. The wait, here and for the lock in PostgreSQL
   * together, lasts at most `DB_LOCK_TIMEOUT_MS`; then it answers 503 `LockTimeout`, retryable.
   * Other instances of HD that share the database wait for the same lock in PostgreSQL.
   */
  async exclusiveTransaction<T>(
    lock: string,
    callback: (executor: QueryExecutor) => Promise<T>,
  ): Promise<T> {
    const limit = this.config.DB_LOCK_TIMEOUT_MS;
    const deadline = Date.now() + limit;
    const release = await this.exclusive.acquire(limit, lockTimeout);
    try {
      return await this.transaction(async (executor) => {
        await executor.query(LOCK_TIMEOUT_SQL, [String(Math.max(1, deadline - Date.now()))]);
        try {
          await executor.query(lock);
        } catch (error: unknown) {
          // lock_timeout ends the wait, or statement_timeout before it.
          if (
            error instanceof ServiceUnavailableException &&
            ['LockTimeout', 'StatementTimeout'].includes(String(errorCode(error)))
          )
            throw lockTimeout();
          throw error;
        }
        // The limit was for this lock only; a later lock wait of the write keeps the usual setting.
        await executor.query(RESET_LOCK_TIMEOUT_SQL);
        return callback(executor);
      });
    } finally {
      release();
    }
  }

  private async transactionOn<T>(
    pool: Pool,
    callback: (executor: QueryExecutor) => Promise<T>,
    options: TransactionOptions = {},
  ): Promise<T> {
    const client = await this.connect(pool);
    // pg emits 'error' on a checked-out client when its connection ends: between two queries, for
    // example while the SHACL worker validates, or during one, after that query has failed. pg-pool
    // listens only while the client is idle, and an 'error' event without a listener would end the
    // process; this one keeps the error, and the transaction answers 503.
    let connectionError: Error | undefined;
    let committing = false;
    const onConnectionError = (error: Error): void => {
      if (connectionError) return;
      connectionError = error;
      this.logger.error(
        `PostgreSQL connection of a running transaction ended${describeSqlState(error)}`,
        stackForLog(error),
      );
    };
    client.on('error', onConnectionError);
    const executor: QueryExecutor = {
      query: <T extends QueryResultRow>(
        sql: string,
        params: readonly unknown[] = [],
      ): Promise<QueryResult<T>> => this.executeQuery<T>(client, sql, params),
    };

    try {
      await this.withReplyLimit(client, () =>
        client.query(
          options.readOnlySnapshot ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN',
        ),
      );

      const requestClient = currentRequestClient();
      if (requestClient) {
        await this.withReplyLimit(client, () =>
          client.query(ATTRIBUTION_SQL, attributionParameters(requestClient)),
        );
      }

      const result = await callback(executor);

      committing = true;
      await this.withReplyLimit(client, () => client.query('COMMIT'));

      return result;
    } catch (caught: unknown) {
      // A value the domain refuses is the caller's error, as a 4xx of the callback is.
      const error = asHttpError(caught);
      if (!connectionError) {
        // A ROLLBACK on a connection that is ending fails too; that failure is not worth a line.
        await this.rollbackQuietly(client, () => connectionError !== undefined);
      }

      // A caller's error (4xx) stays what it is; anything else on a lost connection is the
      // database's.
      if (connectionError && !(error instanceof HttpException && error.getStatus() < 500)) {
        // executeQuery has logged an HttpException already; BEGIN, the attribution and COMMIT have
        // not.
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

  /** Checks the database over a connection of its own, which a busy pool does not hold up. */
  async ping(): Promise<DatabasePingStatus> {
    const startedAt = Date.now();

    try {
      await this.withGeneration((generation) => this.checkHealth(generation.healthPool));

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
      clientCertificateNotAfter: clientCertificate
        ? clientCertificate.notAfter.toISOString()
        : null,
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
      this.logger.error(
        `Cannot load the replaced database TLS files; keeping the current pool${describeClientCertificate(current.material)}: ${errorMessage(error)}`,
      );
      return false;
    }
    if (material.digest === current.material.digest) {
      this.failedDigest = undefined;
      return false;
    }

    const next = this.createGeneration(material);
    try {
      await withTimeout(
        next.pool.query('select 1 as healthy'),
        POOL_PROBE_TIMEOUT_MS,
        'connecting with the new TLS files timed out',
      );
    } catch (error: unknown) {
      void this.endPool(next);
      // The files themselves are fine, so the cause may pass (PostgreSQL restarting): try again on
      // every check, but report it once.
      if (this.unconnectedDigest !== material.digest) {
        this.unconnectedDigest = material.digest;
        this.logger.error(
          `Cannot connect with the replaced database TLS files${describeClientCertificate(material)}; keeping the current pool and trying again: ${errorMessage(error)}`,
        );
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
    this.logger.log(
      `New database connections use the renewed TLS files${describeClientCertificate(material)}; the previous pool ends once its ${current.inFlight} running operation(s) are done`,
    );
    return true;
  }

  private createGeneration(material: PgSslMaterial): PoolGeneration {
    const createPool = (max: number): Pool => {
      const pool = new Pool({
        host: this.config.DB_HOST,
        port: this.config.DB_PORT,
        database: this.config.DB_NAME,
        user: this.config.DB_USER,
        password: this.config.DB_PASSWORD,
        max,
        idleTimeoutMillis: this.config.DB_IDLE_TIMEOUT_MS,
        // Bounds both the wait for a free connection and the time a new one takes to connect.
        connectionTimeoutMillis: this.config.DB_POOL_ACQUIRE_TIMEOUT_MS,
        // Sent when the connection starts, so PostgreSQL cancels a statement that runs longer,
        // whether or not its caller still waits for it.
        statement_timeout: this.config.DB_STATEMENT_TIMEOUT_MS,
        // PostgreSQL ends a session that stays idle in a transaction longer than this, so that a
        // transaction left by an HD process that has gone, or cut off from it, does not hold the
        // validation lock for hours. A transaction of HD is idle while the SHACL worker validates;
        // this lies above an audit's validation together with a write's. Every validation holds the
        // validation lock, so none waits behind another in the worker (#165).
        idle_in_transaction_session_timeout: this.idleInTransactionLimitMs(),
        keepAlive: true,
        keepAliveInitialDelayMillis: KEEPALIVE_INITIAL_DELAY_MS,
        ssl: pgSslOptions(this.config, material),
        types: { getTypeParser: readTimestampsAsText },
      });

      pool.on('error', (error: Error) => {
        this.logger.error('Unexpected PostgreSQL pool error', stackForLog(error));
      });
      pool.on('connect', (client: PoolClient) => this.recordServerCertificate(client));
      return pool;
    };

    return {
      pool: createPool(this.config.DB_POOL_MAX),
      healthPool: createPool(1),
      material,
      inFlight: 0,
      retired: false,
      ended: false,
    };
  }

  /** Runs work on the current pool and keeps a replaced pool open until the work is done. */
  private async withPool<T>(work: (pool: Pool) => Promise<T>): Promise<T> {
    return this.withGeneration((generation) => work(generation.pool));
  }

  private async withGeneration<T>(work: (generation: PoolGeneration) => Promise<T>): Promise<T> {
    const generation = this.active;
    generation.inFlight += 1;

    try {
      return await work(generation);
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

    for (const pool of [generation.pool, generation.healthPool]) {
      try {
        await pool.end();
      } catch (error: unknown) {
        this.logger.warn(`Ending a database pool failed: ${errorMessage(error)}`);
      }
    }
  }

  /**
   * A pooled connection, within `DB_POOL_ACQUIRE_TIMEOUT_MS`. A pool that has none free in time,
   * and a database that cannot be reached or refuses the connection (starting up, shutting down),
   * answer 503 `DatabaseUnavailable`, retryable.
   */
  private async connect(pool: Pool): Promise<PoolClient> {
    try {
      return await pool.connect();
    } catch (error: unknown) {
      // A busy pool is a time limit, like a cancelled statement: a warning without a stack. A
      // database that cannot be reached or refuses the connection is an error.
      if (error instanceof Error && error.message === POOL_WAIT_TIMEOUT) {
        this.logger.warn(
          `No pooled PostgreSQL connection became free within ${this.config.DB_POOL_ACQUIRE_TIMEOUT_MS} ms`,
        );
      } else {
        this.logger.error(
          `Cannot get a PostgreSQL connection${describeSqlState(error)}`,
          stackForLog(error),
        );
      }
      throw new ServiceUnavailableException({
        code: 'DatabaseUnavailable',
        message: 'Database is unavailable',
        retryable: true,
      });
    }
  }

  /** The longest HD waits for the reply to one statement: `DB_STATEMENT_TIMEOUT_MS` and a grace. */
  private replyLimitMs(): number {
    return this.config.DB_STATEMENT_TIMEOUT_MS + REPLY_GRACE_MS;
  }

  /**
   * PostgreSQL's limit on a session idle in a transaction (see createGeneration), at most the
   * largest value PostgreSQL takes: above it, every connection would fail to start.
   */
  private idleInTransactionLimitMs(): number {
    return Math.min(
      this.config.SHACL_AUDIT_TIMEOUT_MS + this.config.SHACL_MUTATION_TIMEOUT_MS + REPLY_GRACE_MS,
      MAX_SETTING_MS,
    );
  }

  /**
   * One statement on the health pool's connection, within the reply limit: a database that keeps
   * the connection open without answering does not hold up `GET /health`. As pg-pool's own
   * pool.query, a client that failed is removed from the pool.
   */
  private async checkHealth(pool: Pool): Promise<void> {
    const client = await pool.connect();
    let failure: Error | undefined;
    const onError = (error: Error): void => {
      failure ??= error;
    };
    client.on('error', onError);
    try {
      await this.withReplyLimit(client, () => client.query('select 1 as healthy'));
    } catch (error: unknown) {
      failure ??= error instanceof Error ? error : new Error(String(error));
      throw error;
    } finally {
      client.release(failure);
      client.off('error', onError);
    }
  }

  /**
   * Runs one statement on `client`. A reply that does not come within the reply limit ends the
   * connection: pg then fails the statement and emits 'error', so a transaction answers 503
   * `Database connection lost`, and the pool drops the client instead of reusing it.
   */
  private async withReplyLimit<T>(client: PoolClient, statement: () => Promise<T>): Promise<T> {
    const limit = this.replyLimitMs();
    const timer = setTimeout(() => {
      this.logger.warn(`No reply from PostgreSQL within ${limit} ms; ending the connection`);
      endConnection(client);
    }, limit);
    try {
      return await statement();
    } finally {
      clearTimeout(timer);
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
    client: PoolClient,
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<QueryResult<T>> {
    try {
      return await this.withReplyLimit(client, () => client.query<T>(sql, [...params]));
    } catch (error: unknown) {
      const sqlState = extractSqlState(error);

      // A time limit, not a fault of the statement: logged as a warning, without the statement's
      // text.
      if (sqlState === QUERY_CANCELED || sqlState === LOCK_NOT_AVAILABLE) {
        this.logger.warn(
          `PostgreSQL ${sqlState === QUERY_CANCELED ? 'cancelled a statement' : 'stopped waiting for a lock'} (SQLSTATE ${sqlState})`,
        );
        throw sqlState === QUERY_CANCELED
          ? new ServiceUnavailableException({
              code: 'StatementTimeout',
              message: 'Database statement time limit exceeded',
              retryable: false,
            })
          : new ServiceUnavailableException({
              code: 'LockTimeout',
              message: 'Timed out waiting for a database lock',
              retryable: true,
            });
      }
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

  private async rollbackQuietly(
    client: PoolClient,
    connectionLost: () => boolean = () => false,
  ): Promise<void> {
    try {
      await this.withReplyLimit(client, () => client.query('ROLLBACK'));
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
  oid === DATE_OID || oid === TIMESTAMP_OID
    ? (value: string) => value
    : types.getTypeParser(oid, format as 'text')) as typeof types.getTypeParser;

function describeClientCertificate(material: PgSslMaterial): string {
  const certificate = material.clientCertificate;
  return certificate
    ? `, client certificate ${certificate.subject} valid until ${certificate.notAfter.toISOString()} (${certificate.fingerprint})`
    : '';
}

/**
 * Ends a client's connection at once, without the goodbye of `client.end()`, which waits for a peer
 * that may never answer. pg fails the statements in flight and emits 'error' on the client.
 */
function endConnection(client: PoolClient): void {
  const stream = (client as { connection?: { stream?: { destroy?: () => void } } }).connection
    ?.stream;
  if (typeof stream?.destroy === 'function') {
    stream.destroy();
  } else {
    void client.end().catch(() => undefined);
  }
}

function isTlsSocket(stream: unknown): stream is Pick<TLSSocket, 'getPeerCertificate'> {
  return typeof (stream as Partial<TLSSocket> | undefined)?.getPeerCertificate === 'function';
}

function describeSqlState(error: unknown): string {
  const sqlState = extractSqlState(error);
  return sqlState ? ` (SQLSTATE ${sqlState})` : '';
}

function lockTimeout(): ServiceUnavailableException {
  return new ServiceUnavailableException({
    code: 'LockTimeout',
    message: 'Timed out waiting for the validation lock',
    retryable: true,
  });
}

function errorCode(exception: ServiceUnavailableException): unknown {
  const response = exception.getResponse();
  return typeof response === 'object' && response !== null
    ? (response as { code?: unknown }).code
    : undefined;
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
