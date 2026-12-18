import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
} from '@nestjs/common';
import { boundedText, escapeLogText } from '../../common/log-text';
import { Worker } from 'node:worker_threads';
import { APP_CONFIG } from '../../infrastructure/db/database.constants';
import { DatabaseService, type QueryExecutor } from '../../infrastructure/db/database.service';
import type { AppConfig } from '../env.schema';
import {
  CoreDatasetRepository,
  validationLock,
  type CoreTerm,
  type CoreTriple,
} from './core-dataset';
import {
  affectedFocusNodes,
  focusSubgraph,
  plannedReader,
  UnreadableNode,
  type DatasetChange,
} from './core-incremental';
import {
  analyzeShapes,
  isShapeChange,
  RDF_FIRST,
  RDF_REST,
  SHACL_NAMESPACE,
  type ReadModel,
} from './core-read-patterns';
import { coreWorkerSource } from './core-worker-source';
import type { ShapeDefinition } from './shape-definition';
import type { ShapeValidationResult } from './validation.types';
import { ValidationFailedException } from './validation.exception';
import { ENGINE_FAILURE_MESSAGE, validationUnavailable } from './validation-errors';

@Injectable()
export class CoreValidationService implements OnModuleDestroy {
  private readonly logger = new Logger(CoreValidationService.name);
  private worker: Worker | undefined;
  private stopped = false;
  private queue: Promise<unknown> = Promise.resolve();
  /** The shapes of the stored dataset as of `fingerprint`, kept for incremental validation. */
  private shapes: { fingerprint: string; triples: CoreTriple[]; model: ReadModel } | undefined;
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
      unsupported: [
        'SHACL-SPARQL',
        'SHACL-JS',
        'SHACL-AF',
        'network imports',
        'recursive shapes',
        'sh:qualifiedValueShapesDisjoint true',
        'sh:flags other than i, m and s',
        'sh:pattern with a repeated part that holds a varying quantifier, more than 25 varying quantifiers, or lookbehind',
        'sh:languageIn tags with upper-case letters',
        'sh:languageIn wildcard *',
        'property paths with an operator around another operator or a sequence, a sequence inside a sequence, or rdf:nil as the whole path',
      ],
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

  async audit(): Promise<ShapeValidationResult> {
    return this.underValidationLock((executor) => this.validateStored(executor, true));
  }

  /**
   * Runs an audit that reads the store under the validation lock, for its whole validation, so
   * writes wait for it with the limit of DB_LOCK_TIMEOUT_MS rather than in the validator's queue,
   * which has none (README, "Limits on waiting"; #165).
   */
  underValidationLock<T>(audit: (executor: QueryExecutor) => Promise<T>): Promise<T> {
    return this.database.exclusiveTransaction(validationLock, audit);
  }

  /**
   * Validates the stored dataset after a write, inside its transaction, and throws when it does not
   * conform. With incremental validation it validates what the change can affect; otherwise, or
   * when the change touches the shapes, the whole dataset. The written triples are read back only
   * when incremental validation needs them.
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
    const result = this.config.SHACL_INCREMENTAL_VALIDATION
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
        false,
        undefined,
        undefined,
        false,
        undefined,
        plannedStructure(change),
      );
    }
    return this.validateChange(executor, change, true, plannedStructure(change));
  }

  /**
   * Incremental validation (core-incremental.ts). It relies on the stored dataset conforming before
   * the change, which every validated write keeps. It falls back to a full validation when the
   * shapes are not known yet, changed since they were read, are changed by this change, or can
   * read without bound, and when a literal node has no stored form to look it up by.
   */
  private async validateChange(
    executor: QueryExecutor,
    change: DatasetChange,
    planned: boolean,
    structure: StructureChange,
  ): Promise<ShapeValidationResult> {
    const fingerprint = await this.datasets.shapeFingerprint(executor);
    const shapes = this.shapes;
    const changed = [...change.deleted, ...change.inserted];
    if (
      !shapes ||
      shapes.fingerprint !== fingerprint ||
      !shapes.model.incremental ||
      changed.some((triple) => isShapeChange(triple, shapes.model))
    ) {
      return planned
        ? this.validatePlannedFully(executor, change, fingerprint, structure)
        : this.validateStored(executor, false, fingerprint, structure);
    }
    // A full validation refuses a dataset above the triple limit when it reads it; an incremental
    // one does not read it, so it counts. A dry run counts the dataset that the change would give.
    const count =
      (await this.datasets.count(executor)) +
      (planned ? change.inserted.length - change.deleted.length : 0);
    if (count > this.config.SHACL_MAX_DATA_TRIPLES)
      throw validationUnavailable('ValidationResourceLimit', 'SHACL dataset triple limit exceeded');
    const stored = this.datasets.reader(executor);
    const reader = planned ? plannedReader(stored, change) : stored;
    let focus: CoreTerm[], subgraph: CoreTriple[];
    try {
      focus = await affectedFocusNodes(shapes.model, change, reader);
      subgraph = focus.length === 0 ? [] : await focusSubgraph(shapes.model, focus, reader);
    } catch (error) {
      // A literal that the store cannot be asked for: a full validation needs no lookup.
      if (!(error instanceof UnreadableNode)) throw error;
      return planned
        ? this.validatePlannedFully(executor, change, fingerprint, structure)
        : this.validateStored(executor, false, fingerprint, structure);
    }
    if (focus.length === 0)
      return { valid: true, conforms: true, errors: [], warnings: [], appliedShapeIds: [] };
    return this.validate(subgraph, false, shapes.triples, undefined, false, focus);
  }

  /** Validates the stored dataset; with incremental validation on, it keeps the shapes it found. */
  private async validateStored(
    executor?: QueryExecutor,
    audit = false,
    knownFingerprint?: string,
    change?: StructureChange,
  ): Promise<ShapeValidationResult> {
    const fingerprint = this.config.SHACL_INCREMENTAL_VALIDATION
      ? (knownFingerprint ?? (await this.datasets.shapeFingerprint(executor)))
      : undefined;
    const result = await this.validate(
      await this.datasets.read(executor, this.config.SHACL_MAX_DATA_TRIPLES),
      audit,
      undefined,
      undefined,
      fingerprint !== undefined,
      undefined,
      change,
    );
    return this.keepShapes(result, fingerprint, []);
  }

  /**
   * Validates a planned dataset in full; its shapes are those stored unless the change touches
   * them.
   */
  private async validatePlannedFully(
    executor: QueryExecutor,
    change: DatasetChange,
    fingerprint: string,
    structure: StructureChange,
  ): Promise<ShapeValidationResult> {
    const deleted = new Set(change.deleted.map((triple) => triple.id));
    const after = [
      ...(await this.datasets.read(executor, this.config.SHACL_MAX_DATA_TRIPLES)).filter(
        (triple) => !deleted.has(triple.id),
      ),
      ...change.inserted,
    ];
    return this.keepShapes(
      await this.validate(after, false, undefined, undefined, true, undefined, structure),
      fingerprint,
      [...change.deleted, ...change.inserted],
    );
  }

  /** Keeps the shapes that a full validation found, unless the validated change touched them. */
  private keepShapes(
    result: ShapeValidationResult,
    fingerprint: string | undefined,
    changed: CoreTriple[],
  ): ShapeValidationResult {
    const { shapeTriples, ...rest } = result;
    if (fingerprint !== undefined && shapeTriples) {
      const model = analyzeShapes(shapeTriples);
      if (!changed.some((triple) => isShapeChange(triple, model)))
        this.shapes = { fingerprint, triples: shapeTriples, model };
    }
    return rest;
  }

  async resolved(subject: string, executor?: QueryExecutor): Promise<ShapeValidationResult> {
    // The worker reports the subject's results only, and takes valid and conforms from them.
    return this.validate(
      await this.datasets.read(executor, this.config.SHACL_MAX_DATA_TRIPLES),
      true,
      undefined,
      subject,
    );
  }

  async explicit(
    subject: string,
    shape: ShapeDefinition,
    executor?: QueryExecutor,
  ): Promise<ShapeValidationResult> {
    const data = await this.datasets.read(executor, this.config.SHACL_MAX_DATA_TRIPLES);
    const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
      SH = 'http://www.w3.org/ns/shacl#',
      XSD = 'http://www.w3.org/2001/XMLSchema#';
    if (
      !data.some(
        (t) =>
          t.subject.value === subject &&
          t.predicate.value === RDF + 'type' &&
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
    const shapes: CoreTriple[] = [];
    const add = (
      s: string,
      p: string,
      o: string,
      literal = false,
      datatype = XSD + 'string',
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
    add(shape.id, RDF + 'type', SH + 'NodeShape');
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
          add(id, SH + name, String(property[name]), true, XSD + 'integer');
      if (property.in) {
        add(id, SH + 'in', property.in.length ? id + '/list/0' : RDF + 'nil');
        property.in.forEach((value, index) => {
          const node = id + '/list/' + index;
          add(
            node,
            RDF + 'first',
            String(value.rawValue),
            value.rdfTermType === 'literal',
            value.rdfDatatype?.replace(/^xsd:/, XSD).replace(/^rdf:/, RDF) ?? XSD + 'string',
            value.language,
          );
          add(
            node,
            RDF + 'rest',
            index + 1 === property.in!.length ? RDF + 'nil' : id + '/list/' + (index + 1),
          );
        });
      }
    }
    return this.validate(data, true, shapes);
  }

  /**
   * `change`, for a write, lets the worker refuse a write that makes stored list or path triples
   * part of the shapes (#163); only its triples that can shape the structure are sent.
   */
  validate(
    triples: CoreTriple[],
    audit = false,
    explicitShapes?: CoreTriple[],
    subject?: string,
    inspect = false,
    focus?: readonly CoreTerm[],
    change?: StructureChange,
  ): Promise<ShapeValidationResult> {
    if (triples.length > this.config.SHACL_MAX_DATA_TRIPLES)
      return Promise.reject(
        validationUnavailable('ValidationResourceLimit', 'SHACL dataset triple limit exceeded'),
      );
    const run = () =>
      new Promise<ShapeValidationResult>((resolve, reject) => {
        // A worker started now would outlive the shutdown.
        if (this.stopped) return reject(this.engineFailure('The service is shutting down', true));
        const worker = (this.worker ??= this.startWorker());
        const timeout = setTimeout(
          () => {
            this.worker = undefined;
            void worker.terminate();
            cleanup();
            reject(
              validationUnavailable('ValidationTimeout', 'SHACL validation time limit exceeded'),
            );
          },
          audit ? this.config.SHACL_AUDIT_TIMEOUT_MS : this.config.SHACL_MUTATION_TIMEOUT_MS,
        );
        const cleanup = () => {
          clearTimeout(timeout);
          worker.off('message', onMessage);
          worker.off('error', onError);
          worker.off('exit', onExit);
        };
        const onMessage = (response: {
          result?: ShapeValidationResult;
          error?: { code: string; message: string };
        }) => {
          cleanup();
          if (response.error)
            reject(
              response.error.code === 'InvalidShapesGraph'
                ? new BadRequestException(response.error)
                : this.engineFailure(response.error.message),
            );
          else resolve(response.result!);
        };
        // A worker that runs out of its heap is a resource limit, as the triple limit is.
        const onError = (error: Error & { code?: string }) => {
          cleanup();
          this.worker = undefined;
          reject(
            error.code === 'ERR_WORKER_OUT_OF_MEMORY'
              ? validationUnavailable('ValidationResourceLimit', 'SHACL worker heap limit exceeded')
              : this.engineFailure(error.message),
          );
        };
        // An exit without an error event: the worker was stopped from outside, so a retry finds a
        // new one.
        const onExit = (code: number) => {
          cleanup();
          this.worker = undefined;
          reject(this.engineFailure('Validation worker exited: ' + code, true));
        };
        // Before the listeners of startWorker, which then see that this validation has handled the
        // end.
        worker.once('message', onMessage);
        worker.prependOnceListener('error', onError);
        worker.prependOnceListener('exit', onExit);
        worker.postMessage({
          triples,
          explicitShapes,
          subject,
          inspect,
          focus,
          maxResults: this.config.SHACL_MAX_REPORT_RESULTS,
          ...(change ? { change } : {}),
        });
      });
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }

  /**
   * Starts a worker and forgets it when it fails or ends between two validations, so that the next
   * one starts another instead of waiting for an answer until its time limit (#216). An `error`
   * without a listener would end the process.
   */
  private startWorker(): Worker {
    const worker = new Worker(coreWorkerSource, {
      eval: true,
      resourceLimits: { maxOldGenerationSizeMb: this.config.SHACL_WORKER_MAX_OLD_GENERATION_MB },
    });
    const ended = (reason: string) => {
      if (this.worker !== worker) return;
      this.worker = undefined;
      this.logger.warn(
        `SHACL validation worker ended between validations: ${escapeLogText(boundedText(reason))}`,
      );
    };
    worker.on('error', (error: Error) => ended(error.message));
    worker.on('exit', (code) => ended('exit code ' + code));
    return worker;
  }

  /** A 503 with a fixed message; the engine's own goes to the log. */
  private engineFailure(message: string, retryable?: boolean) {
    this.logger.warn(`SHACL validation engine failure: ${escapeLogText(boundedText(message))}`);
    return validationUnavailable('ValidationEngineFailure', ENGINE_FAILURE_MESSAGE, retryable);
  }

  async onModuleDestroy() {
    this.stopped = true;
    const worker = this.worker;
    this.worker = undefined;
    await worker?.terminate();
  }
}

// The predicates that shape the structure of the shapes' lists and paths, as the worker's
// STRUCTURE_PREDICATES.
const STRUCTURE_PREDICATES = new Set([
  RDF_FIRST,
  RDF_REST,
  ...[
    'path',
    'in',
    'and',
    'or',
    'xone',
    'languageIn',
    'ignoredProperties',
    'inversePath',
    'alternativePath',
    'zeroOrMorePath',
    'oneOrMorePath',
    'zeroOrOnePath',
  ].map((name) => SHACL_NAMESPACE + name),
]);

/**
 * A write as the caller made it: the deleted triples, the IDs of the inserted ones, and
 * `lastTripleId` before it inserted.
 */
export interface WrittenChange {
  readonly deleted: readonly CoreTriple[];
  readonly insertedIds: readonly string[];
  readonly since: string;
}

/**
 * What the worker needs to refuse a takeover of list or path triples (#163): the deleted triples
 * that can shape the structure of the shapes, the IDs of the inserted triples (the worker finds
 * them among the validated ones), and the IDs of those the write created, rather than stored ones
 * it sent again.
 */
interface StructureChange {
  readonly deleted: readonly CoreTriple[];
  readonly inserted: readonly string[];
  readonly created: readonly string[];
}

function structureTriples(triples: readonly CoreTriple[]): CoreTriple[] {
  return triples.filter((triple) => STRUCTURE_PREDICATES.has(triple.predicate.value));
}

/**
 * A planned change creates every triple it inserts; the dataset it validates holds them beside the
 * stored ones.
 */
function plannedStructure(change: DatasetChange): StructureChange {
  const inserted = change.inserted.map((triple) => triple.id);
  return { deleted: structureTriples(change.deleted), inserted, created: inserted };
}
