import type { CoreTerm, CoreTriple } from '../core-dataset';
import type { ShapeValidationResult } from '../validation.types';

// The messages between HD and the validation worker, over the IPC channel of its process
// (ADR 0012).

/**
 * What the worker needs to refuse a takeover of list or path triples (#163): the deleted triples
 * that can shape the structure of the shapes, the IDs of the inserted triples (the worker finds
 * them among the validated ones), and the IDs of those the write created, rather than stored ones
 * it sent again.
 */
export interface StructureChange {
  readonly deleted: readonly CoreTriple[];
  readonly inserted: readonly string[];
  readonly created: readonly string[];
}

/** A validation. */
export interface WorkerRequest {
  readonly triples: readonly CoreTriple[];
  /** The shapes to validate against, instead of those among the triples. */
  readonly explicitShapes: readonly CoreTriple[] | undefined;
  /** Only this subject's results count (the resolved route). */
  readonly subject: string | undefined;
  /** Whether the result has the shape triples, for incremental validation. */
  readonly inspect: boolean;
  /** The focus nodes of an incremental validation, which validates these alone. */
  readonly focus: readonly CoreTerm[] | undefined;
  /** The most results of the report (SHACL_MAX_REPORT_RESULTS), nested details included. */
  readonly maxResults: number;
  /**
   * The most edges that the paths of the validation follow, summed over its shapes and focus
   * nodes (SHACL_MAX_PATH_EDGES); above it, the worker answers `ValidationWorkLimit`.
   */
  readonly maxPathEdges: number;
  /**
   * The most visits of shapes in the validation, each validation of a shape at a focus node or a
   * value node (SHACL_MAX_SHAPE_VISITS); above it, the worker answers `ValidationWorkLimit`.
   */
  readonly maxShapeVisits: number;
  /**
   * The most results that the validation holds, nested results included (SHACL_MAX_HELD_RESULTS):
   * those that the engine makes, less those that it drops because their constraint holds. Above it,
   * the worker answers `ValidationWorkLimit`. Not `maxResults`, which cuts the report.
   */
  readonly maxHeldResults: number;
  readonly change?: StructureChange;
}

/**
 * A limit of the work of a validation: the edges of its paths, the visits of its shapes, or the
 * results it builds.
 */
export type WorkLimit = 'pathEdges' | 'shapeVisits' | 'results';

/** The answer to a validation: its result, or why it failed. */
export type WorkerResponse =
  | { readonly result: ShapeValidationResult; readonly error?: undefined }
  | {
      readonly result?: undefined;
      readonly error: {
        readonly code: 'InvalidShapesGraph' | 'ValidationWorkLimit' | 'ValidationEngineFailure';
        readonly message: string;
        /** Of `ValidationWorkLimit`: the limit that the validation went over. */
        readonly limit?: WorkLimit;
      };
    };
