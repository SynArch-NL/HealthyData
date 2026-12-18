import { Client } from 'pg';

/** A query that a client was given while it was still running another one. */
export interface QueryOverlap {
  sql: string;
  running: string[];
}

type QueryMethod = (this: Client, ...args: unknown[]) => unknown;

const PG_OVERLAP_WARNING = /already executing a query/;

/**
 * Watches every `pg` client, those of a `Pool` included, for a query that starts while the same
 * client still runs another one, as `Promise.all` over queries on one transaction's client does.
 * pg 8 queues such a query and warns that pg 9 will not ("Calling client.query() when the client
 * is already executing a query is deprecated"); it warns once per process, and only from the
 * third overlapping query on, so a test cannot rely on the warning. This counts the queries in
 * flight per client instead, and also keeps any such warning that the process emits.
 */
export class ClientQueryMonitor {
  readonly overlaps: QueryOverlap[] = [];
  readonly warnings: string[] = [];
  /** The queries that clients started while the monitor was installed. */
  queries = 0;

  private original: QueryMethod | undefined;
  private readonly running = new WeakMap<Client, string[]>();
  private readonly onWarning = (warning: Error): void => {
    if (PG_OVERLAP_WARNING.test(warning.message)) this.warnings.push(warning.message);
  };

  install(): void {
    if (this.original) return;
    const original = Client.prototype.query as unknown as QueryMethod;
    const monitor = this;
    this.original = original;
    (Client.prototype as unknown as { query: QueryMethod }).query = function monitoredQuery(
      this: Client,
      ...args: unknown[]
    ): unknown {
      return monitor.track(this, original, args);
    };
    process.on('warning', this.onWarning);
  }

  uninstall(): void {
    if (!this.original) return;
    (Client.prototype as unknown as { query: QueryMethod }).query = this.original;
    this.original = undefined;
    process.off('warning', this.onWarning);
  }

  reset(): void {
    this.overlaps.length = 0;
    this.warnings.length = 0;
    this.queries = 0;
  }

  private track(client: Client, original: QueryMethod, args: unknown[]): unknown {
    const sql = describeQuery(args[0]);
    const running = this.running.get(client) ?? [];
    this.running.set(client, running);
    if (running.length > 0) this.overlaps.push({ sql, running: [...running] });
    running.push(sql);
    this.queries += 1;

    let finished = false;
    const finish = (): void => {
      if (finished) return;
      finished = true;
      running.splice(running.indexOf(sql), 1);
    };

    // A Pool runs its queries with a callback; the services await the promise of a client.
    const callback = args[args.length - 1];
    if (typeof callback === 'function') {
      args[args.length - 1] = function finishThenCallBack(
        this: unknown,
        ...result: unknown[]
      ): unknown {
        finish();
        return (callback as (...values: unknown[]) => unknown).apply(this, result);
      };
    }

    try {
      const result = original.apply(client, args);
      if (typeof callback !== 'function') {
        if (isPromiseLike(result)) result.then(finish, finish);
        // A submittable query (a cursor or a stream): HD runs none, so it is not followed.
        else finish();
      }
      return result;
    } catch (error: unknown) {
      finish();
      throw error;
    }
  }
}

function describeQuery(query: unknown): string {
  const text = typeof query === 'string' ? query : (query as { text?: unknown } | null)?.text;
  return typeof text === 'string' ? text.replace(/\s+/g, ' ').trim().slice(0, 160) : String(query);
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return typeof (value as { then?: unknown } | null)?.then === 'function';
}
