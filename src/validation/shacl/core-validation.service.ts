import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
} from '@nestjs/common';
import { boundedText, escapeLogText } from '../../common/log-text';
import { type ChildProcess, spawn } from 'node:child_process';
import { dirname, extname, join } from 'node:path';
import { APP_CONFIG } from '../../config/config.constants';
import { DatabaseService, type QueryExecutor } from '../../infrastructure/db/database.service';
import { METADATA_NAMESPACE } from '../../infrastructure/onedb-triples/triple-rdf-metadata';
import type { AppConfig } from '../../config/env.schema';
import {
  CoreDatasetRepository,
  validationLock,
  type CoreTerm,
  type CoreTriple,
} from './core-dataset';
import {
  affectedFocusNodes,
  CostlyChange,
  focusSubgraph,
  plannedReader,
  ReadBudget,
  UnreadableNode,
  type DatasetChange,
} from './core-incremental';
import { analyzeShapes, isShapeChange, type ReadModel } from './core-read-patterns';
import { PATH_OPERATORS, STRUCTURE_PREDICATES, UNSUPPORTED_CONSTRUCTS } from './shacl-constructs';
import {
  RDF_FIRST,
  RDF_NIL,
  RDF_REST,
  RDF_TYPE,
  RDF_NAMESPACE as RDF,
  SH_NODE_SHAPE_URI,
  SHACL_NAMESPACE as SH,
  XSD_INTEGER,
  XSD_NAMESPACE as XSD,
  XSD_STRING,
} from './shacl.constants';
import type { ShapeDefinition } from './shape-definition';
import type { ShapeValidationResult } from './validation.types';
import { ValidationFailedException } from './validation.exception';
import { ENGINE_FAILURE_MESSAGE, validationUnavailable } from './validation-errors';
import type { StructureChange, WorkerRequest, WorkerResponse } from './worker/protocol';

@Injectable()
export class CoreValidationService implements OnModuleDestroy {
  private readonly logger = new Logger(CoreValidationService.name);
  /** The child process that runs the validations (ADR 0012), started at the first one. */
  private worker: ChildProcess | undefined;
  /** Why the last validation process ended, for the line that starts the next one. */
  private lastEnd: string | undefined;
  private stopped = false;
  private queue: Promise<unknown> = Promise.resolve();
  /** The shapes of a committed state of the store, kept for incremental validation. */
  private shapes: KnownShapes | undefined;
  /**
   * Per transaction of `underValidationLock`: the shapes that a valid write found, kept once the
   * transaction has committed.
   */
  private readonly writes = new WeakMap<QueryExecutor, { shapes?: KnownShapes }>();
  /** The reason of the last fallback to a full validation, which `logFallback` logs once. */
  private lastFallback: string | undefined;
  constructor(
    @Inject(CoreDatasetRepository) readonly datasets: CoreDatasetRepository,
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(APP_CONFIG) readonly config: AppConfig,
  ) {}

  capabilities() {
    return {
      engine: 'shacl-engine',
      engineVersion: '1.1.3',
      profile: 'SHACL Core 1.0',
      storage: 'OneDB triples',
      unsupported: [...UNSUPPORTED_CONSTRUCTS],
      incrementalValidation: this.config.SHACL_INCREMENTAL_VALIDATION,
      limits: {
        mutationTimeoutMs: this.config.SHACL_MUTATION_TIMEOUT_MS,
        auditTimeoutMs: this.config.SHACL_AUDIT_TIMEOUT_MS,
        maxDataTriples: this.config.SHACL_MAX_DATA_TRIPLES,
        maxReportResults: this.config.SHACL_MAX_REPORT_RESULTS,
        workerMaxOldGenerationMb: this.config.SHACL_WORKER_MAX_OLD_GENERATION_MB,
      },
    };
  }

  /**
   * Whether the stored shapes let a write validate incrementally, as this process last read them
   * (`GET /validation/capabilities`). It knows them only from a full validation since they last
   * changed. With incremental validation on, it reads the stored shapes' fingerprint, as every
   * incremental write does, through the indexes of `Triples`: the route needs the database, so it
   * is not a liveness probe (`/health` is).
   */
  async storedShapes(): Promise<StoredShapesCapability> {
    if (!this.config.SHACL_INCREMENTAL_VALIDATION)
      return { validation: 'full', reason: 'incremental validation is off' };
    const shapes = this.shapes;
    if (!shapes) return { validation: 'unknown', reason: NOT_KNOWN };
    if (shapes.fingerprint !== (await this.datasets.shapeFingerprint()))
      return { validation: 'unknown', reason: CHANGED };
    return shapes.model.incremental
      ? { validation: 'incremental' }
      : { validation: 'full', reason: shapes.model.reason ?? 'unknown' };
  }

  async audit(): Promise<ShapeValidationResult> {
    return this.underValidationLock(async (executor) => {
      // An audit writes nothing: the shapes it finds are the stored ones, kept at once.
      const { result, shapes } = await this.validateStored(executor, true);
      if (shapes) this.shapes = shapes;
      return result;
    });
  }

  /**
   * Runs a write, a dry run, an audit or a legacy validation in a transaction under the validation
   * lock (`validationLock`). Writes wait for the lock with the limit of DB_LOCK_TIMEOUT_MS rather
   * than in the validator's queue, which has none (docs/api/api-layer.md, "Limits on waiting";
   * #165), and an audit holds it for its whole validation. The shapes that a valid write found
   * are kept once its transaction has committed: a write that is refused or rolled back leaves the
   * kept shapes as they were (#145).
   */
  async underValidationLock<T>(work: (executor: QueryExecutor) => Promise<T>): Promise<T> {
    const write: { shapes?: KnownShapes } = {};
    const result = await this.database.exclusiveTransaction(validationLock, (executor) => {
      this.writes.set(executor, write);
      return work(executor);
    });
    if (write.shapes) this.shapes = write.shapes;
    return result;
  }

  /**
   * Validates the stored dataset after a write, inside its transaction, and throws when it does not
   * conform. With incremental validation it validates what the change can affect; otherwise, or
   * when the change touches the shapes, the whole dataset. The written triples are read back only
   * when incremental validation needs them. The shapes that a full validation found are those of
   * the written dataset: they are kept only when it conforms, once the write has committed.
   */
  async assertWritten(
    executor: QueryExecutor,
    written: WrittenChange,
  ): Promise<ShapeValidationResult> {
    const since = BigInt(written.since);
    const structure = {
      deleted: structureTriples(written.deleted),
      inserted: [...written.insertedIds],
      created: written.insertedIds.filter((id) => BigInt(id) > since),
    };
    const { result, shapes } = this.config.SHACL_INCREMENTAL_VALIDATION
      ? await this.validateChange(
          executor,
          {
            deleted: written.deleted,
            inserted: await this.datasets.readByIds(executor, written.insertedIds),
          },
          false,
          structure,
        )
      : await this.validateStored(executor, false, undefined, structure);
    if (!result.valid) throw new ValidationFailedException(result);
    this.keepOnCommit(executor, shapes);
    return result;
  }

  /**
   * Validates the dataset that a planned change would give, without writing (a dry run). `stored`
   * is the whole stored dataset when the caller has already read it.
   */
  async validatePlanned(
    executor: QueryExecutor,
    change: DatasetChange,
    stored?: CoreTriple[],
  ): Promise<ShapeValidationResult> {
    if (!this.config.SHACL_INCREMENTAL_VALIDATION) {
      const deleted = new Set(change.deleted.map((triple) => triple.id));
      const before =
        stored ?? (await this.datasets.read(executor, this.config.SHACL_MAX_DATA_TRIPLES));
      return this.validate(
        [...before.filter((triple) => !deleted.has(triple.id)), ...change.inserted],
        { change: plannedStructure(change) },
      );
    }
    const { result, shapes } = await this.validateChange(
      executor,
      change,
      true,
      plannedStructure(change),
    );
    // A dry run writes nothing: the shapes it found, which the change does not touch, are the
    // stored ones, kept at once.
    if (shapes) this.shapes = shapes;
    return result;
  }

  /**
   * Incremental validation (core-incremental.ts). It relies on the stored dataset conforming before
   * the change, which every validated write keeps. It falls back to a full validation when the
   * shapes are not known yet, changed since they were read, are changed by this change, or can
   * read without bound (`fullValidationReason`), when a literal node has no stored form to look it
   * up by, and when what the change can affect takes longer to read than a full validation
   * (`ReadBudget`). A full validation gives the shapes it found, for the caller to keep.
   */
  private async validateChange(
    executor: QueryExecutor,
    change: DatasetChange,
    planned: boolean,
    structure: StructureChange,
  ): Promise<Verdict> {
    const fingerprint = await this.datasets.shapeFingerprint(executor);
    const shapes = this.shapes;
    const fallback = (reason: string) => {
      this.logFallback(reason, planned);
      return planned
        ? this.validatePlannedFully(executor, change, fingerprint, structure)
        : this.validateStored(executor, false, fingerprint, structure);
    };
    if (!shapes) return fallback(NOT_KNOWN);
    const reason = fullValidationReason(shapes, fingerprint, [
      ...change.deleted,
      ...change.inserted,
    ]);
    if (reason !== undefined) return fallback(reason);
    // A full validation refuses a dataset above the triple limit when it reads it; an incremental
    // one does not read it, so it counts. A dry run counts the dataset that the change would give.
    const count =
      (await this.datasets.count(executor)) +
      (planned ? change.inserted.length - change.deleted.length : 0);
    if (count > this.config.SHACL_MAX_DATA_TRIPLES)
      throw validationUnavailable('ValidationResourceLimit', 'SHACL dataset triple limit exceeded');
    const stored = this.datasets.reader(executor);
    const reader = planned ? plannedReader(stored, change) : stored;
    const budget = new ReadBudget(count);
    let focus: CoreTerm[], subgraph: CoreTriple[];
    try {
      focus = await affectedFocusNodes(shapes.model, change, reader, budget);
      subgraph = focus.length === 0 ? [] : await focusSubgraph(shapes.model, focus, reader, budget);
    } catch (error) {
      if (error instanceof CostlyChange) return fallback(COSTLY);
      // A literal that the store cannot be asked for: a full validation needs no lookup.
      if (!(error instanceof UnreadableNode)) throw error;
      return fallback(UNREADABLE);
    }
    const result: ShapeValidationResult =
      focus.length === 0
        ? { valid: true, conforms: true, errors: [], warnings: [], appliedShapeIds: [] }
        : await this.validate(subgraph, { explicitShapes: shapes.triples, focus });
    return { result, shapes: undefined };
  }

  /**
   * Validates the stored dataset in full, as stored (an audit) or as a write left it. With
   * incremental validation on, it gives the shapes it found too, for the caller to keep.
   */
  private async validateStored(
    executor: QueryExecutor | undefined,
    audit: boolean,
    knownFingerprint?: string,
    change?: StructureChange,
  ): Promise<Verdict> {
    const fingerprint = this.config.SHACL_INCREMENTAL_VALIDATION
      ? (knownFingerprint ?? (await this.datasets.shapeFingerprint(executor)))
      : undefined;
    const result = await this.validate(
      await this.datasets.read(executor, this.config.SHACL_MAX_DATA_TRIPLES),
      { audit, inspect: fingerprint !== undefined, ...(change ? { change } : {}) },
    );
    return foundShapes(result, fingerprint, []);
  }

  /**
   * Validates a planned dataset in full; it gives the shapes it found, which are those stored,
   * unless the change touches them.
   */
  private async validatePlannedFully(
    executor: QueryExecutor,
    change: DatasetChange,
    fingerprint: string,
    structure: StructureChange,
  ): Promise<Verdict> {
    const deleted = new Set(change.deleted.map((triple) => triple.id));
    const after = [
      ...(await this.datasets.read(executor, this.config.SHACL_MAX_DATA_TRIPLES)).filter(
        (triple) => !deleted.has(triple.id),
      ),
      ...change.inserted,
    ];
    return foundShapes(
      await this.validate(after, { inspect: true, change: structure }),
      fingerprint,
      [...change.deleted, ...change.inserted],
    );
  }

  /**
   * Keeps the shapes of a written dataset once its transaction under the validation lock has
   * committed (`underValidationLock`). A write outside such a transaction keeps none: nothing tells
   * whether it commits.
   */
  private keepOnCommit(executor: QueryExecutor, shapes: KnownShapes | undefined): void {
    const write = this.writes.get(executor);
    if (write && shapes) write.shapes = shapes;
  }

  /**
   * Logs a fallback to a full validation (#145): at `log` when its reason differs from that of the
   * fallback before it, and at `debug` otherwise, so that shapes that every write falls back for
   * give one line, not one per write.
   */
  private logFallback(reason: string, planned: boolean): void {
    const line = `SHACL validation of a ${planned ? 'dry run' : 'write'} falls back to a full validation: ${escapeLogText(reason)}`;
    if (reason === this.lastFallback) this.logger.debug(line);
    else this.logger.log(line);
    this.lastFallback = reason;
  }

  async resolved(subject: string, executor?: QueryExecutor): Promise<ShapeValidationResult> {
    // The worker reports the subject's results only, and takes valid and conforms from them.
    return this.validate(await this.datasets.read(executor, this.config.SHACL_MAX_DATA_TRIPLES), {
      audit: true,
      subject,
    });
  }

  async explicit(
    subject: string,
    shape: ShapeDefinition,
    executor?: QueryExecutor,
  ): Promise<ShapeValidationResult> {
    const data = await this.datasets.read(executor, this.config.SHACL_MAX_DATA_TRIPLES);
    if (
      !data.some(
        (t) =>
          t.subject.value === subject &&
          t.predicate.value === RDF_TYPE &&
          t.object.value === shape.targetClass,
      )
    )
      return {
        valid: false,
        conforms: false,
        errors: [
          {
            code: 'TargetClassMismatch',
            shapeId: shape.id,
            sourceShape: shape.id,
            subject,
            focusNode: subject,
            expectedClass: shape.targetClass,
            severity: SH + 'Violation',
            message: 'Subject does not match explicit targetClass',
            details: [],
          },
        ],
        warnings: [],
        appliedShapeIds: [shape.id],
      };
    // A path of the JSON shape is the predicate it names (#206). The validator takes an IRI with
    // stored rdf:first or path-operator triples as a node of a list or path of the shapes, which
    // the request does not define, so the route refuses such a path and names it.
    const paths = new Set(shape.properties.map((property) => property.path));
    const listed = data.find(
      (t) =>
        t.subject.type === 'iri' &&
        paths.has(t.subject.value) &&
        PATH_NODE_PREDICATES.has(t.predicate.value),
    );
    if (listed)
      throw new BadRequestException({
        code: 'InvalidShapesGraph',
        message: `The path ${listed.subject.value} carries stored rdf:first or path-operator triples, which make it a node of a list or path of the shapes instead of the predicate it names`,
      });
    const shapes: CoreTriple[] = [];
    const add = (
      s: string,
      p: string,
      o: string,
      literal = false,
      datatype = XSD_STRING,
      language?: string,
    ) =>
      shapes.push({
        id: String(shapes.length),
        subject: { type: 'iri', value: s },
        predicate: { type: 'iri', value: p },
        object: literal
          ? { type: 'literal', value: o, datatype, ...(language !== undefined ? { language } : {}) }
          : { type: 'iri', value: o },
      });
    add(shape.id, RDF_TYPE, SH_NODE_SHAPE_URI);
    add(shape.id, SH + 'targetNode', subject);
    for (const [i, property] of shape.properties.entries()) {
      const id = shape.id + '/property/' + i;
      add(shape.id, SH + 'property', id);
      add(id, SH + 'path', property.path);
      for (const name of ['class', 'datatype', 'nodeKind'] as const)
        if (property[name])
          add(
            id,
            SH + name,
            property[name]!.replace(/^xsd:/, XSD).replace(/^rdf:/, RDF).replace(/^sh:/, SH),
          );
      for (const name of ['minCount', 'maxCount'] as const)
        if (property[name] !== undefined)
          add(id, SH + name, String(property[name]), true, XSD_INTEGER);
      if (property.in) {
        // The nodes of the list are named in HD's reserved namespace by the property's position and
        // their own, not after the shape's id (#249): no report shows them, and the worker makes
        // them blank nodes.
        const node = (index: number) => `${METADATA_NAMESPACE}list/${i}/${index}`;
        add(id, SH + 'in', property.in.length ? node(0) : RDF_NIL);
        property.in.forEach((value, index) => {
          add(
            node(index),
            RDF_FIRST,
            String(value.rawValue),
            value.rdfTermType === 'literal',
            value.rdfDatatype?.replace(/^xsd:/, XSD).replace(/^rdf:/, RDF) ?? XSD_STRING,
            value.language,
          );
          add(node(index), RDF_REST, index + 1 === property.in!.length ? RDF_NIL : node(index + 1));
        });
      }
    }
    return this.validate(data, { audit: true, explicitShapes: shapes });
  }

  /** Validates `triples` in the validation process, one validation at a time. */
  validate(
    triples: CoreTriple[],
    {
      audit = false,
      explicitShapes,
      subject,
      inspect = false,
      focus,
      change,
    }: ValidateOptions = {},
  ): Promise<ShapeValidationResult> {
    if (triples.length > this.config.SHACL_MAX_DATA_TRIPLES)
      return Promise.reject(
        validationUnavailable('ValidationResourceLimit', 'SHACL dataset triple limit exceeded'),
      );
    const run = () =>
      new Promise<ShapeValidationResult>((resolve, reject) => {
        // A worker started now would outlive the shutdown.
        if (this.stopped) return reject(this.engineFailure('The service is shutting down', true));
        let worker: ChildProcess;
        try {
          worker = this.worker ??= this.startWorker();
        } catch (error) {
          // Node throws a failed start that it does not report as an `error` event, such as ENOMEM.
          const message = error instanceof Error ? error.message : String(error);
          this.lastEnd = message;
          return reject(this.engineFailure(message));
        }
        const state = this.processes.get(worker)!;
        const limit = audit
          ? this.config.SHACL_AUDIT_TIMEOUT_MS
          : this.config.SHACL_MUTATION_TIMEOUT_MS;
        let settled = false;
        const settle = () => {
          settled = true;
          clearTimeout(timeout);
          if (state.run === current) state.run = undefined;
        };
        const timeout = setTimeout(() => {
          settle();
          this.forget(worker, `stopped after the time limit of ${limit} ms`);
          worker.kill('SIGKILL');
          this.logger.warn(
            `SHACL validation exceeded its time limit of ${limit} ms; its worker was stopped`,
          );
          reject(
            validationUnavailable('ValidationTimeout', 'SHACL validation time limit exceeded'),
          );
        }, limit);
        // The worker's listeners, which last as long as it does (startWorker), hand its events to
        // the validation that it runs.
        const current: WorkerRun = {
          message: (response) => {
            settle();
            if (!response.error) resolve(response.result!);
            else if (response.error.code === 'InvalidShapesGraph')
              reject(new BadRequestException(response.error));
            else if (response.error.code === 'ValidationWorkLimit') {
              // The worker ended the validation itself, and goes on with the next.
              const [limit, setting, value] =
                response.error.limit === 'shapeVisits'
                  ? ['shape visit', 'SHACL_MAX_SHAPE_VISITS', this.config.SHACL_MAX_SHAPE_VISITS]
                  : response.error.limit === 'results'
                    ? ['result', 'SHACL_MAX_HELD_RESULTS', this.config.SHACL_MAX_HELD_RESULTS]
                    : ['path edge', 'SHACL_MAX_PATH_EDGES', this.config.SHACL_MAX_PATH_EDGES];
              this.logger.warn(
                `SHACL validation exceeded its ${limit} limit of ${value} (${setting}); the worker ended it`,
              );
              reject(validationUnavailable('ValidationWorkLimit', `SHACL ${limit} limit exceeded`));
            } else reject(this.engineFailure(response.error.message));
          },
          // The process did not start or could not be stopped (an `error` event), or the validation
          // could not be sent to it. Sending fails when the process's channel has closed, as when
          // it ended after the previous validation: a retry finds a new one. Its callback can come
          // after the validation has ended another way, also after a failed start: then it adds
          // nothing, and the process it would forget may be the next validation's.
          error: (error, retryable) => {
            if (settled) return;
            settle();
            this.forget(worker, error.message);
            worker.kill('SIGKILL');
            reject(this.engineFailure(error.message, retryable));
          },
          // The process ended during the validation. V8 ends a process that runs out of its heap
          // (#248): that is a resource limit, as the triple limit is. An error or a crash would end
          // a new process the same way; only a process stopped from outside may be retried.
          close: (code, signal) => {
            settle();
            const failure = state.output.failure();
            this.forget(worker, failure ?? endOf(code, signal));
            if (failure === OUT_OF_MEMORY) {
              this.logger.warn(
                `SHACL validation worker ran out of its heap of ${this.config.SHACL_WORKER_MAX_OLD_GENERATION_MB} MiB`,
              );
              reject(
                validationUnavailable(
                  'ValidationResourceLimit',
                  'SHACL worker heap limit exceeded',
                ),
              );
            } else
              reject(
                failure !== undefined
                  ? this.engineFailure(failure)
                  : this.engineFailure(
                      'Validation worker exited: ' + (signal ?? code),
                      stoppedFromOutside(code, signal),
                    ),
              );
          },
        };
        state.run = current;
        // A process that could not start for lack of file descriptors has no channel, and its
        // `error` event follows; one whose channel has closed ends, and `close` follows.
        if (!worker.connected) return;
        const request: WorkerRequest = {
          triples,
          explicitShapes,
          subject,
          inspect,
          focus,
          maxResults: this.config.SHACL_MAX_REPORT_RESULTS,
          maxPathEdges: this.config.SHACL_MAX_PATH_EDGES,
          maxShapeVisits: this.config.SHACL_MAX_SHAPE_VISITS,
          maxHeldResults: this.config.SHACL_MAX_HELD_RESULTS,
          ...(change ? { change } : {}),
        };
        worker.send(request, (error) => {
          if (error) current.error(error, true);
        });
      });
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }

  /**
   * Starts the validation process. It is a child process, not a worker thread, so that running out
   * of its heap ends only it (ADR 0012). It runs the program of `workerProgram`, and gets none of
   * HD's settings. It has one listener for each of its events, `message`, `error` and `close`, for
   * as long as it lives: they hand the event to the validation it runs, and otherwise forget the
   * process when it fails or ends between two validations, so that the next one starts another
   * instead of waiting for an answer until its time limit (#216). An `error` without a listener
   * would end HD. A listener for `spawn` logs its start once.
   */
  private startWorker(): ChildProcess {
    const worker = spawn(
      process.execPath,
      [
        `--max-old-space-size=${this.config.SHACL_WORKER_MAX_OLD_GENERATION_MB}`,
        `--stack-size=${WORKER_STACK_KB}`,
        ...workerProgram(),
      ],
      {
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
        serialization: 'advanced',
        env: workerEnvironment(process.env),
      },
    );
    let closed!: () => void;
    const state: WorkerState = {
      output: new ProcessErrorOutput(),
      run: undefined,
      closed: new Promise<void>((resolve) => (closed = resolve)),
    };
    this.processes.set(worker, state);
    worker.stderr?.setEncoding('utf8');
    worker.stderr?.on('data', (chunk: string) => state.output.add(chunk));
    const ended = (reason: string) => {
      if (!this.forget(worker, reason)) return;
      this.logger.warn(
        `SHACL validation worker ended between validations: ${escapeLogText(boundedText(reason))}`,
      );
    };
    worker.on('message', (response: WorkerResponse) => state.run?.message(response));
    worker.on('error', (error: Error) => {
      // A process that did not start has no pid. Node may close it after the error, as it does
      // for a missing program; `closed` settles here so as not to rely on that, and settling it
      // again on `close` does nothing.
      if (worker.pid === undefined) closed();
      if (state.run) state.run.error(error);
      else ended(error.message);
    });
    worker.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
      closed();
      if (state.run) state.run.close(code, signal);
      else ended(state.output.failure() ?? endOf(code, signal));
    });
    // Logged once the process has started, with its pid. A start that fails (a missing program, no
    // processes or file descriptors left) has an `error` instead, which is reported as such.
    const previous = this.lastEnd;
    worker.once('spawn', () => {
      if (previous === undefined)
        this.logger.debug(`SHACL validation worker started (pid ${worker.pid})`);
      else
        this.logger.log(
          `SHACL validation worker restarted (pid ${worker.pid}); the previous one ended: ${escapeLogText(boundedText(previous))}`,
        );
    });
    return worker;
  }

  /**
   * Forgets the validation process if it is the current one, so that the next validation starts
   * another; whether it was.
   */
  private forget(worker: ChildProcess, reason: string): boolean {
    if (this.worker !== worker) return false;
    this.worker = undefined;
    this.lastEnd = reason;
    return true;
  }

  /** Each validation process: what it wrote to its standard error, and the validation it runs. */
  private readonly processes = new WeakMap<ChildProcess, WorkerState>();

  /** A 503 with a fixed message; the engine's own goes to the log. */
  private engineFailure(message: string, retryable?: boolean) {
    this.logger.warn(`SHACL validation engine failure: ${escapeLogText(boundedText(message))}`);
    return validationUnavailable('ValidationEngineFailure', ENGINE_FAILURE_MESSAGE, retryable);
  }

  /**
   * Stops the validation process. A validation that waits in the queue, or that comes later, gets
   * the retryable `503` rather than a process that nothing would stop.
   */
  async onModuleDestroy() {
    this.stopped = true;
    const worker = this.worker;
    this.worker = undefined;
    if (worker) await stopProcess(worker, this.processes.get(worker)!.closed);
  }
}

/**
 * The shapes of the store as of `fingerprint` (`CoreDatasetRepository.shapeFingerprint`). Its
 * premise, that the API only inserts and deletes triples and that new ones get higher IDs, makes
 * two committed states with the same fingerprint have the same triples with the terms that decide
 * the shapes (`SHAPE_FINGERPRINT_TERMS`): SHACL parameters and shape classes, lists,
 * `rdfs:subClassOf` and `owl:imports`, for every HD process that writes through the API. A state
 * that a write left and did not commit can share the fingerprint of a later committed one, so a
 * write's shapes are kept only once it has committed (#145).
 */
interface KnownShapes {
  readonly fingerprint: string;
  readonly triples: CoreTriple[];
  readonly model: ReadModel;
}

/** A verdict, with the shapes that a full validation found, if it may keep them. */
interface Verdict {
  readonly result: ShapeValidationResult;
  readonly shapes: KnownShapes | undefined;
}

/**
 * Whether the stored shapes let a write validate incrementally, as `GET /validation/capabilities`
 * reports it under `storedShapes`.
 */
export interface StoredShapesCapability {
  /**
   * `incremental`: a write that does not touch the shapes validates only what it can affect, unless
   * reading that falls back (`validateChange`).
   * `full`: every write validates in full. `unknown`: this process has not read the shapes since
   * it started or since they last changed, until the next full validation of a write that commits,
   * or a dry run or an audit, reads them.
   */
  readonly validation: 'incremental' | 'full' | 'unknown';
  /** Why not `incremental`. */
  readonly reason?: string;
}

const NOT_KNOWN = 'the shapes are not known yet';
const CHANGED = 'the stored shapes have changed since they were read';
const UNREADABLE = 'a literal node cannot be looked up by its stored form';
const COSTLY = 'what the change can affect takes longer to read than a full validation';

/**
 * Why a change is validated in full under the known shapes, or nothing when it need not be. A
 * change that touches the shapes says so before the fingerprint is compared: its commit changes the
 * fingerprint that its dry run read, and both give the same reason, which `logFallback` logs once.
 */
function fullValidationReason(
  shapes: KnownShapes,
  fingerprint: string,
  changed: readonly CoreTriple[],
): string | undefined {
  if (changed.some((triple) => isShapeChange(triple, shapes.model)))
    return 'the change touches the shapes';
  if (shapes.fingerprint !== fingerprint) return CHANGED;
  if (!shapes.model.incremental)
    return `the stored shapes do not validate incrementally: ${shapes.model.reason ?? 'unknown'}`;
  return undefined;
}

/**
 * The result of a full validation without its shape triples, and the shapes they make with
 * `fingerprint`, unless the validated change touched them.
 */
function foundShapes(
  result: ShapeValidationResult,
  fingerprint: string | undefined,
  changed: readonly CoreTriple[],
): Verdict {
  const { shapeTriples, ...rest } = result;
  if (fingerprint === undefined || !shapeTriples) return { result: rest, shapes: undefined };
  const model = analyzeShapes(shapeTriples);
  return {
    result: rest,
    shapes: changed.some((triple) => isShapeChange(triple, model))
      ? undefined
      : { fingerprint, triples: shapeTriples, model },
  };
}

/** How the events of a validation process end the validation that it runs. */
interface WorkerRun {
  message(response: WorkerResponse): void;
  error(error: Error, retryable?: boolean): void;
  close(code: number | null, signal: NodeJS.Signals | null): void;
}

/** A validation process, as its listeners see it. */
interface WorkerState {
  readonly output: ProcessErrorOutput;
  /** The validation it runs, between its start and its end. */
  run: WorkerRun | undefined;
  /** Settles when the process has ended and its output has closed, or when it did not start. */
  readonly closed: Promise<void>;
}

/** What a validation is, beside its triples. */
export interface ValidateOptions {
  /** An audit or a legacy route, with the time limit of an audit. */
  readonly audit?: boolean;
  /** The shapes to validate against, instead of those among the triples. */
  readonly explicitShapes?: CoreTriple[];
  /** Only this subject's results count (the resolved route). */
  readonly subject?: string;
  /** Whether the result has the shape triples, which incremental validation keeps. */
  readonly inspect?: boolean;
  /** The focus nodes of an incremental validation, which validates these alone. */
  readonly focus?: readonly CoreTerm[];
  /**
   * For a write, lets the worker refuse a write that makes stored list or path triples part of the
   * shapes (#163); only its triples that can shape the structure are sent.
   */
  readonly change?: StructureChange;
}

/**
 * How the validation process runs its program (`worker/main.ts`), compiled with the rest of HD: the
 * build runs `worker/main.js` beside this file. When HD runs from its TypeScript sources (`npm run
 * dev` and the tests), the process runs `worker/main.ts` through `@swc-node/register`, the hook of
 * `npm run dev`, which Node finds from the working directory, as it does for `npm run dev`.
 */
export function workerProgram(file = __filename): string[] {
  const source = extname(file) === '.ts';
  const main = join(dirname(file), 'worker', source ? 'main.ts' : 'main.js');
  return source ? ['--require', '@swc-node/register', main] : [main];
}

/** The predicates that shape the structure of the shapes' lists and paths. */
const STRUCTURE = new Set(STRUCTURE_PREDICATES);
/**
 * The predicates that make a path a node of a list or path of the shapes, as the worker's structure
 * of the shapes takes them: `rdf:first` makes it a list, a path operator a path.
 */
const PATH_NODE_PREDICATES: ReadonlySet<string> = new Set([RDF_FIRST, ...PATH_OPERATORS]);

/**
 * A write as the caller made it: the deleted triples, the IDs of the inserted ones, and
 * `lastTripleId` before it inserted.
 */
export interface WrittenChange {
  readonly deleted: readonly CoreTriple[];
  readonly insertedIds: readonly string[];
  readonly since: string;
}

function structureTriples(triples: readonly CoreTriple[]): CoreTriple[] {
  return triples.filter((triple) => STRUCTURE.has(triple.predicate.value));
}

/**
 * A planned change creates every triple it inserts; the dataset it validates holds them beside the
 * stored ones.
 */
function plannedStructure(change: DatasetChange): StructureChange {
  const inserted = change.inserted.map((triple) => triple.id);
  return { deleted: structureTriples(change.deleted), inserted, created: inserted };
}

/**
 * The stack of a worker thread, which the validation ran in before ADR 0012: Node gives it 4 MiB
 * and lets V8 stop 192 KiB before its end. A process's main thread gets V8's default of about
 * 1 MiB instead, too little for shapes nested a few thousand deep; the operating system gives it
 * 8 MiB (Linux's default `ulimit -s`, also in HD's image).
 */
const WORKER_STACK_KB = 4 * 1024 - 192;
/** The last characters of a validation process's standard error that are kept, for its failure. */
const ERROR_OUTPUT_KEPT = 4096;
const OUT_OF_MEMORY = 'JavaScript heap out of memory';

/** What a validation process wrote to its standard error, for why it failed. */
export class ProcessErrorOutput {
  private text = '';
  private outOfMemory = false;

  add(chunk: string): void {
    const text = this.text + chunk;
    // V8 writes its fatal error before a native stack trace, which can be longer than what is kept.
    if (text.includes(OUT_OF_MEMORY)) this.outOfMemory = true;
    this.text = text.slice(-ERROR_OUTPUT_KEPT);
  }

  /** Out of its heap, the first line of an error that ended it, or nothing for an end without. */
  failure(): string | undefined {
    if (this.outOfMemory) return OUT_OF_MEMORY;
    return this.text
      .split('\n')
      .map((line) => line.trim())
      .find((line) => /^[A-Za-z]*Error\b/.test(line));
  }
}

/**
 * The environment of a validation process: the time zone and the locale, and none of HD's settings,
 * such as its database password and its clients.
 */
export function workerEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([name]) => name === 'TZ' || name === 'LANG' || name.startsWith('LC_'),
    ),
  );
}

/**
 * Whether a validation process that ended without an error was stopped from outside, so that a
 * new process may succeed: a signal that asks it to stop (`SIGKILL` also from the system's
 * out-of-memory killer), or its own end when its channel closed. A crash signal (`SIGSEGV`,
 * `SIGABRT`, …) or an exit code would end a new process the same way.
 */
export function stoppedFromOutside(code: number | null, signal: NodeJS.Signals | null): boolean {
  return signal === null ? code === 0 : STOP_SIGNALS.has(signal);
}
const STOP_SIGNALS: ReadonlySet<NodeJS.Signals> = new Set([
  'SIGTERM',
  'SIGKILL',
  'SIGINT',
  'SIGHUP',
]);

/** Ends a validation process and waits until it has, by the promise that its end settles. */
function stopProcess(worker: ChildProcess, closed: Promise<void>): Promise<void> {
  if (worker.exitCode !== null || worker.signalCode !== null) return Promise.resolve();
  worker.kill('SIGKILL');
  return closed;
}

/** How a validation process ended without an error of its own. */
function endOf(code: number | null, signal: NodeJS.Signals | null): string {
  return signal ? 'signal ' + signal : 'exit code ' + code;
}
