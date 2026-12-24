import model from '@rdfjs/data-model';
import datasets from '@rdfjs/dataset';
import toNTriples from '@rdfjs/to-ntriples';
import { Edge as GrapoiEdge, PathList as GrapoiPathList } from 'grapoi';
import { Validator as ShaclValidator } from 'shacl-engine';
import engineCompareTerms from 'shacl-engine/lib/compareTerms.js';
import Context from 'shacl-engine/lib/Context.js';
import Shape from 'shacl-engine/lib/Shape.js';

// The engine and its RDF/JS packages, typed by what the validation worker reads of them. They ship
// no types (untyped-modules.d.ts), so these interfaces are the worker's assumptions: the README of
// shacl-engine documents `new Validator`, `validate` and `report.conforms`, and the worker also
// reads the internals below. tests/validation/engine-fields.spec.ts checks each field on the
// engine's own objects, so that an engine that loses one fails a test rather than a validation.

/** An RDF/JS term; `language` and `datatype` are a literal's. */
export interface Term {
  readonly termType: 'NamedNode' | 'BlankNode' | 'Literal' | 'Variable' | 'DefaultGraph';
  readonly value: string;
  readonly language?: string;
  readonly datatype?: Term;
}

export interface Quad {
  readonly subject: Term;
  readonly predicate: Term;
  readonly object: Term;
}

/** An RDF/JS dataset, which the worker only builds and iterates. */
export type Dataset = Iterable<Quad>;

/** The RDF/JS data factory, with a dataset. */
export interface Factory {
  namedNode(value: string): Term;
  blankNode(value?: string): Term;
  literal(value: string, languageOrDatatype?: string | Term): Term;
  quad(subject: Term, predicate: Term, object: Term): Quad;
  dataset(quads?: Iterable<Quad>): Dataset;
}

/** A dataset of `@rdfjs/dataset` (`DatasetCore`), by what the worker's subclass reads of it. */
export interface DatasetCore {
  /** The number it gave its last new term: it gives the next new term the number after it. */
  _id: number;
  add(quad: Quad): unknown;
}

/**
 * A pointer into a graph (grapoi): the terms it points at, and the steps from them. It iterates a
 * pointer for each of its paths, at the term of that path.
 */
export interface Ptr extends Iterable<NodePtr> {
  /** The term, when it points at exactly one. */
  readonly term: Term | undefined;
  readonly terms: readonly Term[];
  /** The value of the term, when it points at exactly one. */
  readonly value: string | undefined;
  out(predicates: readonly Term[]): Ptr;
  node(terms: readonly Term[]): Ptr;
  /** The members of the RDF list it points at, or nothing when it points at no list. */
  list(): Iterable<NodePtr> | undefined;
  /** Every node that the path reaches. */
  executeAll(path: readonly PathStep[]): Ptr;
}

/** A pointer at one node: a shape, a focus node, a value. */
export interface NodePtr extends Ptr {
  readonly term: Term;
}

/**
 * One step of a path as the engine parses it (its parsePath): from the term at the `start` of a
 * quad with one of the predicates to the term at its `end`.
 */
export interface PathStep {
  readonly predicates: readonly Term[];
  readonly quantifier: 'one' | 'zeroOrMore' | 'oneOrMore' | 'zeroOrOne';
  readonly start: 'subject' | 'object';
  readonly end: 'subject' | 'object';
}

/** A dataset as a step of a path reads it: the quads that match a pattern, `null` for any term. */
export interface MatchDataset {
  match(
    subject: Term | null,
    predicate: Term | null,
    object: Term | null,
    graph: Term | null,
  ): Iterable<Quad>;
}

/** An edge of a path (grapoi's Edge): a quad, walked from its start to its end. */
export interface GraphEdge {
  readonly quad: Quad;
}

/** One path of a pointer (grapoi's Path): from a node, through its edges, to the term it is at. */
export interface GraphPath {
  /** The term it is at; `null` for a pointer at any node. */
  readonly term: Term | null;
  readonly dataset: MatchDataset;
  /** The quads of its edges. */
  quads(): Iterable<Quad>;
  /** The path with one more edge. */
  extend(edge: GraphEdge): GraphPath;
}

/** A pointer as a step of its path sees it (grapoi's PathList): its paths, and their factory. */
export interface StepPtr extends Ptr {
  readonly ptrs: readonly GraphPath[];
  readonly factory: object | undefined;
}

/** How a pointer takes one step of a path, and any other instruction of grapoi. */
export type StepMethod = (this: StepPtr, instruction: Readonly<Record<string, unknown>>) => StepPtr;

/** A shape of the validator. */
export interface EngineShape {
  readonly ptr: NodePtr;
  readonly deactivated: boolean | undefined;
  /** Its `sh:message` values. */
  readonly message: readonly Term[];
  /** The validator that the shape is of. */
  readonly validator: EngineValidator;
  resolveTargets(context: { readonly focusNode: Ptr }): Promise<Ptr>;
  /** Validates the shape in `context` (see validateEachVisit), and gives back the context. */
  validate(context: VisitContext): Promise<ReportContext>;
}

/** A result of the validator, with the results of nested shapes. */
export interface EngineResult {
  readonly args: Record<string, unknown>;
  readonly constraintComponent: Term;
  readonly focusNode: NodePtr;
  /** The steps of its path; none for a node shape. */
  readonly path: readonly PathStep[] | null;
  readonly results: readonly EngineResult[];
  readonly severity: Term;
  /** Its shape; reassigned for a moment to read the message of the constraint alone. */
  shape: EngineShape;
  /** The messages, with the values of `args` in place. */
  readonly message: readonly Term[];
  readonly value: NodePtr | undefined;
}

/** The context of a constraint, as the engine gives it to a validation of its registry. */
export interface ConstraintContext {
  readonly valueOrNode: NodePtr;
  test(
    success: boolean,
    constraintComponent: Term,
    result: { args: Record<string, unknown>; message: Term[]; value: NodePtr },
  ): void;
}

/** A constraint compiled for a shape, as a validation of the engine's registry gives it. */
export interface CompiledConstraint {
  generic(context: ConstraintContext): void;
}

/** The context in which the engine tells validations apart (`Context.prototype.id`). */
export interface EngineContext {
  readonly shape: EngineShape;
  readonly focusNode: NodePtr;
  readonly valuePaths: readonly ({ quads(): Iterable<Quad> } | undefined)[] | undefined;
}

export interface EngineValidator {
  /** Every shape of the shapes graph, by its term. */
  readonly shapes: { values(): Iterable<EngineShape> };
  /** The shape of a node of the shapes graph, made when the validator has none for it yet. */
  shape(ptr: NodePtr): EngineShape;
  validate(
    data: { readonly dataset: Dataset; readonly terms?: readonly Term[] },
    shapes?: readonly Ptr[],
  ): Promise<{ readonly results: readonly EngineResult[] }>;
}

export interface ValidatorOptions {
  readonly factory: Factory;
  readonly details: boolean;
  /** Validations that replace the engine's own, by their parameter. */
  readonly validations: readonly [
    Term,
    (shape: EngineShape) => CompiledConstraint | EachValueConstraint | LogicalConstraint,
  ][];
}

/** The context of a constraint at a focus node, with the data that the focus node is in. */
export interface FocusContext {
  readonly focusNode: NodePtr & { readonly dataset: MatchDataset };
  /** Adds a result when `success` is false; without a value, the result has the context's. */
  test(
    success: boolean,
    constraintComponent: Term,
    result: { args: Record<string, unknown>; message: Term[]; value?: NodePtr },
  ): void;
}

/** The context of a constraint at the focus node of a node shape, or at a value of a shape. */
export interface NodeOrValueContext extends FocusContext {
  readonly valueOrNode: NodePtr;
}

/** The context of a constraint that reads all values of a property shape at once. */
export interface PropertyValuesContext extends FocusContext {
  /** The values of the property shape at the focus node, each once. */
  readonly values: Ptr & Iterable<NodePtr>;
}

/**
 * A constraint compiled for a shape, as the engine's own sh:hasValue, sh:equals, sh:disjoint,
 * sh:lessThan and sh:lessThanOrEquals give it, which the worker runs for each value of the
 * parameter (#78). The engine calls `node` at the focus node of a node shape, `property` with all
 * values of a property shape at once, and `generic` at each value or at the focus node.
 */
export interface EachValueConstraint {
  node?(context: NodeOrValueContext): void;
  property?(context: PropertyValuesContext): void;
  generic?(context: NodeOrValueContext): void;
}

/** The report of a context: whether it conforms, and its results. */
export interface EngineReport {
  readonly conforms: boolean;
  readonly results: readonly EngineResult[];
}

/** A context of the engine, by the report that its results go to. */
export interface ReportContext {
  readonly report: EngineReport;
}

/**
 * The context of a constraint at the focus node of a node shape or at a value of a property shape,
 * as the engine gives it to its sh:and, sh:or and sh:xone, which the worker runs for each list of
 * the parameter (#301).
 */
export interface LogicalContext {
  readonly valueOrNode: NodePtr;
  /** A context at `focusNode` with a report of its own, as a child of this one. */
  create(options: { readonly child: true; readonly focusNode: NodePtr }): VisitContext;
  /** Adds a result when `success` is false, with the results of the shapes of the list. */
  test(
    success: boolean,
    constraintComponent: Term,
    result: { results: readonly EngineResult[]; value: NodePtr },
  ): void;
}

/** A constraint compiled for a shape, as the engine's own sh:and, sh:or and sh:xone give it. */
export interface LogicalConstraint {
  generic(context: LogicalContext): Promise<void>;
}

export const Validator: new (dataset: Dataset, options: ValidatorOptions) => EngineValidator =
  ShaclValidator;

/** A pointer at every node of a dataset, as the engine starts from. */
export const PathList: new (graph: { dataset: Dataset; factory: Factory }) => Ptr = GrapoiPathList;

/** An edge of grapoi, as its paths are made of. */
export const Edge: new (edge: {
  readonly dataset: MatchDataset;
  readonly start: 'subject' | 'object';
  readonly end: 'subject' | 'object';
  readonly quad: Quad;
}) => GraphEdge = GrapoiEdge;

// The pointer of grapoi, which the engine follows a path with: each step (`execute`, which
// `executeAll` calls for each step of a path) makes a new one with the paths that the step reaches.
const pointer = (GrapoiPathList as { prototype: object }).prototype;
const ownStep = Object.getOwnPropertyDescriptor(pointer, 'execute')?.value as unknown;
const ownDataset = Object.getOwnPropertyDescriptor(pointer, 'dataset')?.get;
if (typeof ownStep !== 'function' || !ownDataset)
  throw new Error('grapoi has changed: its PathList has no execute method or dataset getter');

/** grapoi's own step of a pointer, `PathList.prototype.execute`. */
export const engineStep = ownStep as StepMethod;

/**
 * Replaces how a pointer takes a step of a path (#194): `step` is given each instruction, with
 * grapoi's own step for the instructions it leaves to grapoi.
 */
export function replaceStep(
  step: (this: StepPtr, instruction: Readonly<Record<string, unknown>>, own: StepMethod) => StepPtr,
): void {
  (pointer as { execute: StepMethod }).execute = function (instruction) {
    return step.call(this, instruction, engineStep);
  };
}

// Every pointer works out its dataset once (#281), where grapoi works it out from all its paths
// each time it is asked. The engine asks the pointer of a property shape's values once for each
// value (its `node`), so a focus node with many values took time that grew with their square. The
// paths of a pointer do not change once it is made, nor does the dataset of a path.
const datasetOf = new WeakMap<object, unknown>();
Object.defineProperty(pointer, 'dataset', {
  configurable: true,
  get(this: object): unknown {
    if (!datasetOf.has(this)) datasetOf.set(this, ownDataset.call(this));
    return datasetOf.get(this);
  },
});

/** A pointer at `paths`, with the factory of `ptr`. */
export function pointerAt(ptr: StepPtr, paths: readonly GraphPath[]): StepPtr {
  return new (
    GrapoiPathList as new (options: {
      readonly factory: object | undefined;
      readonly ptrs: readonly GraphPath[];
    }) => StepPtr
  )({ factory: ptr.factory, ptrs: paths });
}

/** A term in N-Triples. */
export const toNT: (term: Term) => string = toNTriples;

/**
 * The engine's comparison of two terms for sh:lessThan and sh:lessThanOrEquals: below zero, zero
 * or above it, or `null` for terms that it does not compare.
 */
export const compareTerms: (a: Term, b: Term) => number | null = engineCompareTerms;

/**
 * The number after which a dataset of the worker numbers its terms. The dataset keys its indexes,
 * objects in objects, by the numbers of their terms, which it counts from 1. V8 gives an object
 * whose first integer key is below 1,024 an array of elements longer than that key: under a term
 * numbered near 1,000, an index takes about 12 KiB instead of about 200 bytes, and a predicate has
 * one under each of its subjects and objects. With keys above 1,024 an index stays a sparse
 * dictionary until it has many keys; then V8 makes it an array as long as its largest key, so a
 * higher start costs more: from 2^20, about 11 MiB more for each index of 200,000 keys.
 */
export const TERM_NUMBER_START = 2 ** 16;

/** The class of the datasets of `@rdfjs/dataset`. */
const PackageDataset: new () => DatasetCore & Dataset = datasets.dataset().constructor;

/** A dataset of the package that numbers its terms after TERM_NUMBER_START. */
class SparseDataset extends PackageDataset {
  // The package's match() makes the dataset of its result with this constructor too.
  constructor(quads?: Iterable<Quad>) {
    super();
    this._id = TERM_NUMBER_START;
    if (quads) for (const quad of quads) this.add(quad);
  }
}

/** The data factory of the engine's own RDF/JS packages, with their dataset. */
export const factory: Factory = Object.create(model);
factory.dataset = (quads) => new SparseDataset(quads);

/**
 * Replaces the text by which the engine tells validations apart (#222): of the context's shape and
 * focus node, or of another shape for the same focus node.
 */
export function identifyContexts(
  id: (this: EngineContext, options?: { readonly shape?: EngineShape }) => string,
): void {
  (Context as { prototype: { id: unknown } }).prototype.id = id;
}

// The engine's context, which records each result of a validation (`result`) and the verdict of
// each constraint (`test`).
const context = (Context as { prototype: object }).prototype;
function ownMethod(name: string): (this: object, ...args: unknown[]) => void {
  const method = Object.getOwnPropertyDescriptor(context, name)?.value as unknown;
  if (typeof method !== 'function')
    throw new Error(`shacl-engine has changed: its Context has no ${name} method`);
  return method as (this: object, ...args: unknown[]) => void;
}
const recordResult = ownMethod('result');
const recordVerdict = ownMethod('test');

/**
 * Calls `take` before the engine records each result (#302), and the engine's own
 * `Context.prototype.result` after it. The engine makes every result there: of a constraint, and
 * of a nested shape, which another result holds in its details.
 *
 * Calls `settle` before the engine's own `Context.prototype.test` with the verdict of a constraint
 * and the results of the nested validations that the constraint hands to it (`sh:and`, `sh:or`,
 * `sh:xone`, `sh:not`, `sh:node`, a qualified shape, and HD's own checks of each list). When the
 * constraint holds, the engine drops them (without `debug`, the result of a constraint that holds
 * is not made); when it does not, its result holds them.
 */
export function countEachResult(
  take: () => void,
  settle: (holds: boolean, results: readonly EngineResult[]) => void,
): void {
  (context as { result: unknown }).result = function (this: object, ...args: unknown[]) {
    take();
    recordResult.apply(this, args);
  };
  (context as { test: unknown }).test = function (this: object, ...args: unknown[]) {
    const results = (args[2] as { results?: unknown } | undefined)?.results;
    if (Array.isArray(results) && results.length > 0)
      settle(args[0] === true, results as EngineResult[]);
    recordVerdict.apply(this, args);
  };
}

/** The results of a run by the text of their context, which the engine keeps to replay them. */
export interface ResultStore {
  has(id: string): boolean;
  get(id: string): Iterable<EngineResult> | undefined;
  set(id: string, results: Set<EngineResult>): unknown;
}

/**
 * The context in which the engine validates a shape at a focus node: the node, the report that the
 * results of the shape go to, and its store of results.
 */
export interface VisitContext extends ReportContext {
  readonly focusNode: NodePtr;
  /** Shared by the contexts made from it; each result goes in (`Context.prototype.result`). */
  results: ResultStore;
}

/** A shape of the engine, by what validates its constraints at a focus node (`ShapeValidator`). */
export interface VisitedShape {
  readonly shapeValidator: { validate(context: VisitContext): Promise<VisitContext> };
}

/** The shapes that a validation knows to conform at a node (#312). */
export interface ConformingShapes {
  has(shape: VisitedShape, node: Term): boolean;
  add(shape: VisitedShape, node: Term): void;
}

// The shape of the engine, which a validation enters by `validate` wherever it reaches the shape:
// at a target, and from sh:node, sh:property, sh:qualifiedValueShape, sh:and, sh:or, sh:xone and
// sh:not.
const shape = (Shape as { prototype: object }).prototype;
if (
  typeof Object.getOwnPropertyDescriptor(shape, 'validate')?.value !== 'function' ||
  !Object.getOwnPropertyDescriptor(shape, 'shapeValidator')?.get
)
  throw new Error(
    'shacl-engine has changed: its Shape has no validate method or shapeValidator getter',
  );

/** A store of results that keeps none: once no validation is replayed, nothing reads it. */
const noResults: ResultStore = { has: () => false, get: () => undefined, set: () => undefined };

/**
 * Replaces how the engine enters a shape (#102), so that it validates the shape wherever a
 * validation reaches it, unless `conforming` has it at that node, and calls `visit` before each
 * validation. The engine's `Shape.prototype.validate` validates a shape once for each focus node
 * and value paths in a run, and when it reaches the shape there again, replays the results that it
 * stored under the shape's own context. Those leave out the results of the shape's nested property
 * shapes, stored under theirs; and the engine marks the shape before its validation ends, while it
 * validates the branches of sh:and, sh:or, sh:xone and a qualified count side by side. So a replay
 * could miss a violation or make one. The contexts that the shape validates in get a store that
 * keeps no results, as nothing replays them.
 *
 * When a visit adds no result to the report of its context, not even a warning, the shape conforms
 * at the node, and `conforming` gets the two (#312). What a shape gives at a node does not depend
 * on the route there: the `value` of the context is unset or the node itself. So a visit that
 * starts after it would add nothing either, and is left out. Visits that share a report run one
 * after another; each of those that the engine runs side by side has a report of its own.
 *
 * The worker refuses recursive shapes, so a validation reaches a shape along finitely many routes.
 * The number of its visits can still grow exponentially with the nesting of shapes that fail, that
 * branches side by side reach, or that meet at a literal, which `visit` bounds.
 */
export function validateEachVisit(visit: () => void, conforming: ConformingShapes): void {
  (shape as { validate: unknown }).validate = async function (
    this: VisitedShape,
    context: VisitContext,
  ) {
    const { term } = context.focusNode,
      { results } = context.report;
    if (conforming.has(this, term)) return context;
    visit();
    context.results = noResults;
    const before = results.length;
    await this.shapeValidator.validate(context);
    if (results.length === before) conforming.add(this, term);
    return context;
  };
}
