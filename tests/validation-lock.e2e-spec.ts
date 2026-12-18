import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppModule } from '../src/app.module';
import { configureHttpApp } from '../src/app.setup';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import { CoreValidationService } from '../src/validation/shacl/core-validation.service';
import { authenticateAsTestClient } from './auth/test-client.helper';
import {
  configureOneDbTestEnv,
  ensureOneDbTestDatabase,
  ensureOneDbTestSchema,
  resetOneDbTestData,
} from './onedb-test-db';

/*
 * Every write route takes the validation lock, so concurrent writes that each conform on their own
 * and violate a shape together cannot both commit (AGENTS.md, "Rules"). The tests send such writes
 * at the same time to two instances of HD that share the database: the instances exclude each other
 * only through the lock in PostgreSQL, the writes of one instance also through its queue.
 *
 * Two writes that the lock does not exclude overlap only for as long as both are between their
 * insert and their validation, which is short. The tests hold each write there until a second write
 * arrives, or for `HOLD_MS`. Under the lock no second write can arrive, so each write waits the full
 * time; without it the two are released together, both read before either commits, and both
 * conform. The hold counts those meetings.
 */

const base = 'https://validation-lock.test/';
const SH = 'http://www.w3.org/ns/shacl#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const WRITES = 8;
const HOLD_MS = 150;

type Term = { term: string };
type TripleBody = { subject: Term; predicate: Term; object: Term };
const iri = (value: string): Term => ({ term: `<${value}>` });
const triple = (s: string, p: string, o: Term): TripleBody => ({
  subject: iri(s),
  predicate: iri(p),
  object: o,
});

/** Holds a write between its insert and its validation; see the comment at the top. */
const hold = {
  active: false,
  meetings: 0,
  waiting: [] as Array<() => void>,
  wait(): Promise<void> {
    if (!this.active) return Promise.resolve();
    return new Promise((resolve) => {
      const release = (): void => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        this.waiting.splice(this.waiting.indexOf(release), 1);
        resolve();
      }, HOLD_MS);
      this.waiting.push(release);
      if (this.waiting.length > 1) {
        this.meetings += 1;
        for (const waiter of this.waiting.splice(0)) waiter();
      }
    });
  },
};

type Route = 'POST /triples' | 'all-or-nothing batch' | 'best-effort batch' | 'transaction';
type Outcome = 'written' | 'refused';
const STALE_HASH = 'Touched subject graphs have changed';
const ALREADY_DELETED = 'Deleted triples are missing or duplicated';
const TIMEOUT_MS = 20_000;

/**
 * The refusals a case expects: a validation failure with the code `violation`, and for a transaction
 * the `409` messages it may answer, and whether its validation may fail instead (`transactionViolates`).
 */
interface Refusals {
  violation: string;
  transactionConflicts: readonly string[];
  transactionViolates: boolean;
}
interface Write {
  route: Route;
  app: NestFastifyApplication;
  insert?: TripleBody;
  deleteTripleIds?: string[];
  expectedStateHash?: string;
}

describe.each([false, true])('the validation lock, incremental validation %s', (incremental) => {
  let apps: NestFastifyApplication[] = [];
  let db: DatabaseService;
  const assertWritten = CoreValidationService.prototype.assertWritten;

  beforeAll(async () => {
    configureOneDbTestEnv();
    process.env.SHACL_INCREMENTAL_VALIDATION = String(incremental);
    await ensureOneDbTestDatabase();
    vi.spyOn(CoreValidationService.prototype, 'assertWritten').mockImplementation(async function (
      this: CoreValidationService,
      ...args: Parameters<CoreValidationService['assertWritten']>
    ) {
      await hold.wait();
      return assertWritten.apply(this, args);
    });
    for (let instance = 0; instance < 2; instance += 1) {
      const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
      const app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
      configureHttpApp(app, { enableSwagger: false });
      authenticateAsTestClient(app);
      await app.init();
      await app.getHttpAdapter().getInstance().ready();
      apps.push(app);
      db ??= module.get(DatabaseService);
    }
    await ensureOneDbTestSchema(db);
  });

  beforeEach(async () => {
    await resetOneDbTestData(db);
    hold.meetings = 0;
  });

  afterAll(async () => {
    for (const app of apps) await app.close();
    apps = [];
    vi.restoreAllMocks();
    delete process.env.SHACL_INCREMENTAL_VALIDATION;
  });

  /**
   * Stores triples outside the race and returns their IDs. Each instance then audits the store, which
   * makes it read the shapes again: the tables restart their IDs for each test, and the shape
   * fingerprint of incremental validation is the count and the highest ID of the shape triples, so an
   * instance could otherwise take the shapes of the test before for a shape with the same IDs.
   */
  async function store(items: TripleBody[]): Promise<string[]> {
    const response = await apps[0]!.inject({
      method: 'POST',
      url: '/triples/batch',
      payload: { mode: 'all-or-nothing', items },
    });
    expect(response.statusCode, response.body).toBe(201);
    for (const app of apps)
      expect((await app.inject({ method: 'POST', url: '/validation/dataset' })).json().valid).toBe(
        true,
      );
    return response
      .json()
      .items.map((item: { triple: { tripleId: string } }) => item.triple.tripleId);
  }

  function transactionBody(write: Write, dryRun: boolean) {
    return {
      deleteTripleIds: write.deleteTripleIds ?? [],
      insert: write.insert ? [write.insert] : [],
      dryRun,
      ...(dryRun ? {} : { expectedStateHash: write.expectedStateHash }),
    };
  }

  /** A transaction write with the state hash of its dry run, taken before the race. */
  async function withDryRun(write: Write): Promise<Write> {
    const preview = await apps[0]!.inject({
      method: 'POST',
      url: '/triples/transaction',
      payload: transactionBody(write, true),
    });
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.json().validation.valid).toBe(true);
    return { ...write, expectedStateHash: preview.json().expectedStateHash };
  }

  /**
   * The outcome of one write. A refusal must be one that `refusals` expects; any other answer fails
   * the test. A best-effort item reports only the status and message of its error, not the code.
   */
  async function send(write: Write, refusals: Refusals): Promise<Outcome> {
    const { app, route } = write;
    const response =
      route === 'POST /triples'
        ? await app.inject({ method: 'POST', url: '/triples', payload: write.insert! })
        : route === 'transaction'
          ? await app.inject({
              method: 'POST',
              url: '/triples/transaction',
              payload: transactionBody(write, false),
            })
          : await app.inject({
              method: 'POST',
              url: '/triples/batch',
              payload: {
                mode: route === 'best-effort batch' ? 'best-effort' : 'all-or-nothing',
                items: [write.insert],
              },
            });
    const body = response.json();
    if (route === 'best-effort batch' && response.statusCode === 201) {
      if (body.succeeded === 1) return 'written';
      // A best-effort item reports the status and message of its error, not the validation results.
      if (
        body.failed === 1 &&
        body.items[0]?.error?.statusCode === 400 &&
        body.items[0].error.message === 'SHACL validation failed'
      )
        return 'refused';
    } else if (response.statusCode === (route === 'transaction' ? 200 : 201)) {
      return 'written';
    } else if (
      response.statusCode === 400 &&
      body.message === 'SHACL validation failed' &&
      body.errors.some((error: { code: string }) => error.code === refusals.violation) &&
      (route !== 'transaction' || refusals.transactionViolates)
    ) {
      return 'refused';
    } else if (
      route === 'transaction' &&
      response.statusCode === 409 &&
      refusals.transactionConflicts.includes(body.message)
    ) {
      return 'refused';
    }
    throw new Error(`${route}: unexpected answer ${response.statusCode} ${response.body}`);
  }

  /** Sends the writes at the same time and returns their outcomes, in order, once all have ended. */
  async function race(writes: Write[], refusals: Refusals): Promise<Outcome[]> {
    hold.active = true;
    // Every write ends before the test does, also when one fails: the next test empties the tables.
    const settled = await Promise.allSettled(writes.map((write) => send(write, refusals)));
    hold.active = false;
    return settled.map((result) => {
      if (result.status === 'rejected') throw result.reason;
      return result.value;
    });
  }

  async function expectConformingStore(): Promise<void> {
    expect(hold.meetings, 'writes between their insert and their validation at the same time').toBe(
      0,
    );
    const audit = await apps[1]!.inject({ method: 'POST', url: '/validation/dataset' });
    expect(audit.statusCode).toBe(200);
    expect(audit.json()).toMatchObject({ valid: true, conforms: true });
  }

  /*
   * Values for one property under `sh:maxCount 1`, a different one per write. The writes alternate
   * between the route under test and POST /triples, and the instances take two of each in turn.
   */
  it.each<Route>(['POST /triples', 'all-or-nothing batch', 'best-effort batch', 'transaction'])(
    'lets one of the values sent through %s and POST /triples commit',
    async (route) => {
      const subject = base + 's';
      const predicate = base + 'value';
      await store([
        triple(base + 'S', RDF + 'type', iri(SH + 'NodeShape')),
        triple(base + 'S', SH + 'targetNode', iri(subject)),
        triple(base + 'S', SH + 'property', iri(base + 'P')),
        triple(base + 'P', SH + 'path', iri(predicate)),
        triple(base + 'P', SH + 'maxCount', { term: `"1"^^<${XSD}integer>` }),
      ]);
      const writes: Write[] = [];
      for (let index = 0; index < WRITES; index += 1) {
        const write: Write = {
          route: index % 2 === 0 ? route : 'POST /triples',
          app: apps[Math.floor(index / 2) % 2]!,
          insert: triple(subject, predicate, { term: JSON.stringify(`value ${index}`) }),
        };
        writes.push(write.route === 'transaction' ? await withDryRun(write) : write);
      }

      // A transaction's dry run was made before the race, so once a value has committed its hash is
      // stale: the commit answers 409 under the lock, before it reads anything it validates.
      const outcomes = await race(writes, {
        violation: 'MaxCountViolation',
        transactionConflicts: [STALE_HASH],
        transactionViolates: false,
      });

      expect(outcomes.filter((outcome) => outcome === 'written')).toHaveLength(1);
      await expectConformingStore();
    },
    TIMEOUT_MS,
  );

  /*
   * The test above cannot catch an all-or-nothing batch without the lock: a batch upserts the
   * `valueList` rows of all its terms, existing ones included, so it holds row locks on the shared
   * subject and predicate that every other write of that test waits for. Here the batches link to a
   * node while transactions delete the node's type: the deletion shares no row with a batch.
   */
  it(
    "lets either the links sent as all-or-nothing batches or the deletion of the linked node's type commit",
    async () => {
      const person = base + 'o';
      await store([
        triple(base + 'L', RDF + 'type', iri(SH + 'NodeShape')),
        triple(base + 'L', SH + 'targetSubjectsOf', iri(base + 'link')),
        triple(base + 'L', SH + 'property', iri(base + 'LP')),
        triple(base + 'LP', SH + 'path', iri(base + 'link')),
        triple(base + 'LP', SH + 'class', iri(base + 'Person')),
      ]);
      const [typeTriple] = await store([triple(person, RDF + 'type', iri(base + 'Person'))]);
      const writes: Write[] = [];
      for (let index = 0; index < WRITES; index += 1) {
        const app = apps[Math.floor(index / 2) % 2]!;
        writes.push(
          index % 2 === 0
            ? {
                route: 'all-or-nothing batch',
                app,
                insert: triple(`${base}s${index}`, base + 'link', iri(person)),
              }
            : await withDryRun({ route: 'transaction', app, deleteTripleIds: [typeTriple!] }),
        );
      }

      // A batch does not touch the graph of the person, so a deletion's hash stays fresh: once the type
      // is gone the other deletions find no triple to delete, and after a link a deletion fails validation.
      const outcomes = await race(writes, {
        violation: 'ClassMismatch',
        transactionConflicts: [ALREADY_DELETED],
        transactionViolates: true,
      });

      const written = (route: Route) =>
        outcomes.filter((outcome, index) => outcome === 'written' && writes[index]!.route === route)
          .length;
      expect(written('transaction') + written('all-or-nothing batch')).toBeGreaterThan(0);
      expect(
        written('transaction') === 0 || written('all-or-nothing batch') === 0,
        `${written('transaction')} deletions and ${written('all-or-nothing batch')} links written`,
      ).toBe(true);
      await expectConformingStore();
    },
    TIMEOUT_MS,
  );
});
