// Measures what the `in` values of the JSON shape of POST /validation/subjects/:subjectValueListId
// cost the validation worker (#259): a shape with as many values as VALIDATION_SHAPE_MAX_IN_VALUES
// takes at most must validate on the worker heap, in each layout below.
//
//   npx tsx scripts/measure-shape-in-values.ts            # each layout at the largest maximum
//   npx tsx scripts/measure-shape-in-values.ts 12000      # each layout at 12,000 values
//   npx tsx scripts/measure-shape-in-values.ts --search   # and the most values that validate
//
// The shape goes through the route's mapper and CoreValidationService.explicit, as a request does,
// each in a worker of its own, over a store of the subject alone: its class and a value of each
// property. No database is used. The run at the largest maximum exits with 1 when a layout fails.
//
// Environment: SHACL_WORKER_MAX_OLD_GENERATION_MB (default 1024), HTTP_BODY_LIMIT_BYTES (default
// 8 MiB: the long values fill it, and a larger body is not sent) and SHACL_AUDIT_TIMEOUT_MS. The
// worker's peak resident memory comes from /proc, where there is one. V8 lets it grow towards the
// heap limit before it collects, so the smallest heap that validates a shape is what it needs.
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';

import { HttpException, Logger } from '@nestjs/common';

import {
  SHAPE_IRI_MAX_LENGTH,
  type ValidateSubjectAgainstShapeDto,
} from '../src/api/validation/validation.contracts';
import { toShapeDefinition } from '../src/api/validation/validation.request-mapper';
import { parseEnv } from '../src/config/env.schema';
import type { DatabaseService } from '../src/infrastructure/db/database.service';
import type { CoreDatasetRepository, CoreTriple } from '../src/validation/shacl/core-dataset';
import { CoreValidationService } from '../src/validation/shacl/core-validation.service';

const EX = 'https://shape-in-values.example/';
const SUBJECT = `${EX}subject`;
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const XSD_STRING = 'http://www.w3.org/2001/XMLSchema#string';

const PASSED = [
  'SHACL_WORKER_MAX_OLD_GENERATION_MB',
  'HTTP_BODY_LIMIT_BYTES',
  'SHACL_AUDIT_TIMEOUT_MS',
];
const environment: NodeJS.ProcessEnv = {
  NODE_ENV: 'test',
  TLS_MODE: 'off',
  AUTH_DISABLED: 'true',
  DB_SSL_MODE: 'disable',
  // Required by the schema; nothing connects to a database.
  DB_HOST: 'localhost',
  DB_NAME: 'none',
  DB_USER: 'none',
  ...Object.fromEntries(
    PASSED.filter((name) => process.env[name]).map((name) => [name, process.env[name]]),
  ),
};
const config = parseEnv(environment);
// The service's own lines: each start of a worker, and each end of one for its heap.
Logger.overrideLogger(['error']);

/** The largest value of a setting that the schema takes. */
function largestAccepted(name: string): number {
  let low = 1,
    high = 2 ** 31;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    try {
      parseEnv({ ...environment, [name]: String(middle) });
      low = middle;
    } catch {
      high = middle - 1;
    }
  }
  return low;
}

interface Layout {
  readonly name: string;
  /** Over how many properties the values are spread evenly, at most one per value. */
  readonly properties: number;
  readonly kind: 'iri' | 'literal';
  /** Long values fill the body limit; short ones have about 45 characters. */
  readonly long?: boolean;
  /** The shape's id, target class, paths and classes as long as SHAPE_IRI_MAX_LENGTH allows. */
  readonly longShapeIris?: boolean;
  /** With long IRIs: the shape's id of U+4E2D, a character of one UTF-16 code unit outside ASCII. */
  readonly wideId?: boolean;
  /** Each property also has a class, a node kind, a minimum and a maximum count. */
  readonly constraints?: boolean;
  /** Whether the subject's value of each property is in its list; otherwise it is a violation. */
  readonly conforms?: boolean;
}

const defaultProperties = config.VALIDATION_SHAPE_MAX_PROPERTIES;
const largestProperties = largestAccepted('VALIDATION_SHAPE_MAX_PROPERTIES');
const LAYOUTS: readonly Layout[] = [
  { name: 'one property, IRIs', properties: 1, kind: 'iri' },
  { name: 'one property, IRIs, the subject conforms', properties: 1, kind: 'iri', conforms: true },
  { name: 'one property, strings', properties: 1, kind: 'literal' },
  { name: 'one property, IRIs that fill the body limit', properties: 1, kind: 'iri', long: true },
  {
    name: `one property, IRIs, the shape's IRIs of ${SHAPE_IRI_MAX_LENGTH} characters`,
    properties: 1,
    kind: 'iri',
    longShapeIris: true,
  },
  { name: '10 properties, IRIs', properties: 10, kind: 'iri' },
  { name: '100 properties, IRIs', properties: 100, kind: 'iri' },
  { name: `${defaultProperties} properties, IRIs`, properties: defaultProperties, kind: 'iri' },
  { name: `${largestProperties} properties, IRIs`, properties: largestProperties, kind: 'iri' },
  {
    name: `${defaultProperties} properties, IRIs, each with class, nodeKind, minCount and maxCount`,
    properties: defaultProperties,
    kind: 'iri',
    constraints: true,
  },
  {
    name: `${defaultProperties} properties, IRIs, each with class, nodeKind, minCount and maxCount, the shape's IRIs of ${SHAPE_IRI_MAX_LENGTH} characters`,
    properties: defaultProperties,
    kind: 'iri',
    constraints: true,
    longShapeIris: true,
  },
  {
    name: `${defaultProperties} properties, IRIs, each with class, nodeKind, minCount and maxCount, the shape's IRIs of ${SHAPE_IRI_MAX_LENGTH} characters, its id of U+4E2D`,
    properties: defaultProperties,
    kind: 'iri',
    constraints: true,
    longShapeIris: true,
    wideId: true,
  },
];

type Shape = ValidateSubjectAgainstShapeDto['shape'];

/** The shape of a request with `values` values in `layout`, and the length of its body in bytes. */
function shapeOf(layout: Layout, values: number): { shape: Shape; bytes: number } {
  const properties = Math.min(layout.properties, values);
  const iri = (text: string, fill = 'x') =>
    layout.longShapeIris ? `${EX}${text}/`.padEnd(SHAPE_IRI_MAX_LENGTH, fill) : `${EX}${text}`;
  const build = (padding: string): Shape => ({
    id: iri('Shape', layout.wideId ? '\u4E2D' : 'x'),
    targetClass: iri('Class'),
    properties: Array.from({ length: properties }, (_, p) => ({
      path: iri(`property/${p}`),
      ...(layout.constraints
        ? { class: iri(`Class/${p}`), nodeKind: 'sh:IRI', minCount: 1, maxCount: 1 }
        : {}),
      in: Array.from(
        { length: Math.floor(values / properties) + (p < values % properties ? 1 : 0) },
        (_, v) => {
          const text = `${p}-${v}${padding}`;
          return { term: layout.kind === 'iri' ? `<${EX}value/${text}>` : JSON.stringify(text) };
        },
      ),
    })),
  });
  const size = (shape: Shape) => Buffer.byteLength(JSON.stringify({ shape }));
  const short = build('');
  if (!layout.long) return { shape: short, bytes: size(short) };
  // The same padding for each value, as much as the body limit leaves.
  const room = Math.max(0, config.HTTP_BODY_LIMIT_BYTES - size(short));
  const shape = build('x'.repeat(Math.floor(room / values)));
  return { shape, bytes: size(shape) };
}

/** The stored triples: the subject's class, and a value of each property. */
function storeOf(layout: Layout, shape: Shape): CoreTriple[] {
  return [
    [RDF_TYPE, { type: 'iri', value: shape.targetClass }] as const,
    ...shape.properties.map((property, p) => {
      const text = layout.conforms ? `${p}-0` : 'absent';
      const object: CoreTriple['object'] =
        layout.kind === 'iri'
          ? { type: 'iri', value: `${EX}value/${text}` }
          : { type: 'literal', value: text, datatype: XSD_STRING };
      return [property.path, object] as const;
    }),
  ].map(([predicate, object], index) => ({
    id: String(index + 1),
    subject: { type: 'iri', value: SUBJECT },
    predicate: { type: 'iri', value: predicate },
    object,
  }));
}

/** The peak resident memory of this process's only child, the worker, in MiB, from /proc. */
function workerPeakMib(): number | undefined {
  try {
    const children = readFileSync(`/proc/${process.pid}/task/${process.pid}/children`, 'utf8');
    const status = readFileSync(`/proc/${children.trim().split(/\s+/)[0]}/status`, 'utf8');
    const kib = /VmHWM:\s+(\d+) kB/.exec(status)?.[1];
    return kib === undefined ? undefined : Math.round(Number(kib) / 1024);
  } catch {
    return undefined;
  }
}

type Verdict = 'validated' | 'failed' | 'body';

/** Validates a shape of `values` values in `layout`, in a worker of its own. */
async function measure(layout: Layout, values: number): Promise<Verdict> {
  const { shape, bytes } = shapeOf(layout, values);
  const head = `${layout.name}: ${values} values, body ${(bytes / 2 ** 20).toFixed(1)} MiB`;
  if (bytes > config.HTTP_BODY_LIMIT_BYTES) {
    console.log(`${head}: above HTTP_BODY_LIMIT_BYTES, HD answers 413`);
    return 'body';
  }
  const store = storeOf(layout, shape);
  const core = new CoreValidationService(
    { read: async () => store } as unknown as CoreDatasetRepository,
    {} as DatabaseService,
    config,
  );
  const definition = toShapeDefinition(shape, {
    maxProperties: largestProperties,
    maxInValues: values,
  });
  const started = performance.now();
  const seconds = () => `${((performance.now() - started) / 1000).toFixed(1)} s`;
  try {
    const result = await core.explicit(SUBJECT, definition);
    const peak = workerPeakMib();
    console.log(
      `${head}: validated in ${seconds()} (valid ${result.valid}, ${result.errors.length} errors${result.truncated ? ', truncated' : ''})${peak === undefined ? '' : `, worker peak RSS ${peak} MiB`}`,
    );
    return 'validated';
  } catch (error) {
    const code =
      error instanceof HttpException
        ? `${error.getStatus()} ${(error.getResponse() as { code?: string }).code ?? error.message}`
        : String(error);
    console.log(`${head}: ${code} after ${seconds()}`);
    return 'failed';
  } finally {
    await core.onModuleDestroy();
  }
}

/** The most values that validate in `layout`, to within 1,000, from the outcome at `known`. */
async function mostValidating(layout: Layout, known: number, verdict: Verdict): Promise<string> {
  let low = verdict === 'validated' ? known : 0;
  let high = verdict === 'validated' ? undefined : known;
  let bodyStops = verdict === 'body';
  while (high === undefined || high - low > 1000) {
    const probe =
      high === undefined ? low * 2 : Math.max(low + 1, Math.round((low + high) / 2000) * 1000);
    const outcome = await measure(layout, probe);
    if (outcome === 'validated') low = probe;
    else {
      high = probe;
      bodyStops = outcome === 'body';
    }
  }
  return `${layout.name}: ${low} values validate, ${high} ${bodyStops ? 'do not fit the body limit' : 'do not'}`;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const given = args.find((arg) => /^\d+$/.test(arg));
  const largest = largestAccepted('VALIDATION_SHAPE_MAX_IN_VALUES');
  const values = given === undefined ? largest : Number(given);
  console.log(
    `VALIDATION_SHAPE_MAX_IN_VALUES takes at most ${largest}. Worker heap ${config.SHACL_WORKER_MAX_OLD_GENERATION_MB} MiB, body limit ${config.HTTP_BODY_LIMIT_BYTES} bytes, Node ${process.version}.`,
  );
  const verdicts: Verdict[] = [];
  for (const layout of LAYOUTS) verdicts.push(await measure(layout, values));
  if (args.includes('--search')) {
    const found: string[] = [];
    for (const [index, layout] of LAYOUTS.entries())
      found.push(await mostValidating(layout, values, verdicts[index]!));
    console.log(['', 'To within 1,000:', ...found].join('\n'));
  }
  // Only the run at the largest maximum judges the schema.
  if (given === undefined && verdicts.includes('failed')) {
    console.log(`A layout failed at ${largest} values: lower the maximum of the schema.`);
    process.exitCode = 1;
  }
}

void main();
