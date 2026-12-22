import model from '@rdfjs/data-model';
import datasets from '@rdfjs/dataset';
import toNTriples from '@rdfjs/to-ntriples';
import { Edge as GrapoiEdge, PathList as GrapoiPathList } from 'grapoi';
import { Validator as ShaclValidator } from 'shacl-engine';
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

/** A pointer into a graph (grapoi): the terms it points at, and the steps from them. */
export interface Ptr {
  /** The term, when it points at exactly one. */
  readonly term: Term | undefined;
  readonly terms: readonly Term[];
  /** The value of the term, when it points at exactly one. */
  readonly value: string | undefined;
  out(predicates: readonly Term[]): Ptr;
  node(terms: readonly Term[]): Ptr;
  /** The members of the RDF list it points at, or nothing when it points at no list. */
  list(): Iterable<Ptr> | undefined;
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
  /** What validates it: its constraints, at the focus node of a context, into its report. */
  readonly shapeValidator: EngineShapeValidator;
  /** The validator of its shapes graph, which gives the shape of a node of it. */
  readonly validator: { shape(ptr: Ptr): EngineShape };
  resolveTargets(context: { readonly focusNode: Ptr }): Promise<Ptr>;
}

/** The validator of one shape (the engine's ShapeValidator). */
export interface EngineShapeValidator {
  /** Runs the constraints of the shape, nested shapes included, and adds their results. */
  validate(context: EngineContext): Promise<unknown>;
}

/** A result of the validator, with the results of nested shapes. */
export interface EngineResult {
  readonly args: Record<string, unknown>;
  readonly constraintComponent: Term;
  readonly focusNode: NodePtr;
  /** The steps of its path; none for a node shape. */
  readonly path: readonly PathStep[] | null;
  /**
   * The results of nested shapes, of a constraint of the engine. The worker's constraints that
   * validate a value against shapes keep theirs beside the result (`nestedResults` in report.ts).
   */
  readonly results: readonly EngineResult[];
  readonly severity: Term;
  /** Its shape; reassigned for a moment to read the message of the constraint alone. */
  shape: EngineShape;
  /** The messages, with the values of `args` in place. */
  readonly message: readonly Term[];
  readonly value: NodePtr | undefined;
}

/**
 * The context of a constraint, as the engine gives it to a validation of its registry: for a value
 * or a focus node (`generic`), or for all values of a property shape at once (`property`).
 */
export interface ConstraintContext {
  readonly valueOrNode: NodePtr;
  /** The report that a result of the constraint goes to: the last of its results, after a test. */
  readonly report: EngineReport;
  /**
   * The same context at another focus node, as a constraint validates a node against a shape;
   * with `valuePaths`, without the paths by which the context reached its value.
   */
  create(options: {
    readonly focusNode: NodePtr;
    readonly value?: NodePtr;
    readonly valuePaths?: readonly never[];
  }): EngineContext;
  /** Adds a result when `success` is false; without a value, the result has the context's. */
  test(
    success: boolean,
    constraintComponent: Term,
    result: { args?: Record<string, unknown>; message?: Term[]; value?: NodePtr },
  ): void;
}

/** The context of the constraints of a property shape that read all of its values at once. */
export interface ValuesContext extends ConstraintContext {
  /** The values of the property shape at the focus node, each once. */
  readonly values: Iterable<NodePtr>;
}

/** A constraint compiled for a shape, as a validation of the engine's registry gives it. */
export interface CompiledConstraint {
  generic?(context: ConstraintContext): void | Promise<void>;
  property?(context: ValuesContext): Promise<void>;
}

/**
 * The report of a validation, or of a run of the validator: the results that its contexts added.
 * The results that the worker shares with it are not among them (`share` in report.ts).
 */
export interface EngineReport {
  readonly results: EngineResult[];
}

/**
 * The context in which the engine validates a shape at a focus node, and tells validations apart
 * (`Context.prototype.id`).
 */
export interface EngineContext {
  readonly shape: EngineShape;
  readonly focusNode: NodePtr;
  readonly valuePaths: readonly ({ quads(): Iterable<Quad> } | undefined)[] | undefined;
  /** The report that the results in this context go to. */
  readonly report: EngineReport;
  /** One object for every context of a run of the validator (`validate`), and only for those. */
  readonly processed: object;
  /** The same context with a report of its own. */
  create(options: { readonly child: true }): EngineContext;
  /** The text by which the engine tells validations apart: see {@link identifyContexts}. */
  id(options?: { readonly shape?: EngineShape }): string;
}

export interface EngineValidator {
  /** Every shape of the shapes graph, by its term. */
  readonly shapes: { values(): Iterable<EngineShape> };
  /** A run of the validator, whose report it gives. */
  validate(
    data: { readonly dataset: Dataset; readonly terms?: readonly Term[] },
    shapes?: readonly Ptr[],
  ): Promise<EngineReport>;
}

export interface ValidatorOptions {
  readonly factory: Factory;
  readonly details: boolean;
  /** Validations that replace the engine's own, by their parameter. */
  readonly validations: readonly [Term, (shape: EngineShape) => CompiledConstraint][];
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

// The shape of the engine, whose validate method every validation of a shape goes through: of a
// root shape at a target, and of a shape that a constraint applies.
const shapeClass = (Shape as { prototype: { validate?: unknown } }).prototype;
if (typeof shapeClass.validate !== 'function')
  throw new Error('shacl-engine has changed: its Shape has no validate method');

/**
 * Replaces how the engine validates a shape at the focus node of a context (#102): `validate`
 * adds the results to the context's report and gives the context back, as the engine's method does.
 */
export function replaceShapeValidation(
  validate: (this: EngineShape, context: EngineContext) => Promise<EngineContext>,
): void {
  shapeClass.validate = validate;
}
