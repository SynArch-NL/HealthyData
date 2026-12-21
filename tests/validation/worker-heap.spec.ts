import { describe, expect, it } from 'vitest';

import type { DatabaseService } from '../../src/infrastructure/db/database.service';
import type { CoreDatasetRepository, CoreTriple } from '../../src/validation/shacl/core-dataset';
import { CoreValidationService } from '../../src/validation/shacl/core-validation.service';
import {
  RDF_TYPE,
  SHACL_NAMESPACE as SH,
  XSD_INTEGER,
  XSD_STRING,
} from '../../src/validation/shacl/shacl.constants';
import {
  type Dataset,
  factory,
  TERM_NUMBER_START,
  type Term,
} from '../../src/validation/shacl/worker/engine';
import { configurationWarnings, parseEnv, workerHeapHolds } from '../../src/config/env.schema';
import { TEST_ENV } from '../test-config.helper';

describe('heap of the SHACL validation worker', () => {
  // #151: the smaller of 1 and 2 GB that holds a full validation at the default triple limit.
  it('defaults to 1024 MB and accepts a larger heap for larger datasets', () => {
    expect(parseEnv(TEST_ENV).SHACL_WORKER_MAX_OLD_GENERATION_MB).toBe(1024);
    expect(
      parseEnv({ ...TEST_ENV, SHACL_WORKER_MAX_OLD_GENERATION_MB: '2048' })
        .SHACL_WORKER_MAX_OLD_GENERATION_MB,
    ).toBe(2048);
  });

  // #283: measured, a full validation takes up to about 28 MiB plus 2.26 KiB per triple; the
  // warning keeps a margin of 25%.
  it('warns at start when the triple limit is more than the heap holds with a margin', () => {
    expect(workerHeapHolds(1024)).toBe(347_520);
    expect(workerHeapHolds(2048)).toBe(718_208);
    const heapWarnings = (env: Record<string, string>) =>
      configurationWarnings(parseEnv({ ...TEST_ENV, ...env })).filter((warning) =>
        warning.startsWith('SHACL_MAX_DATA_TRIPLES='),
      );

    expect(heapWarnings({})).toEqual([]);
    expect(heapWarnings({ SHACL_WORKER_MAX_OLD_GENERATION_MB: '512' })).toEqual([
      'SHACL_MAX_DATA_TRIPLES=250000 is more than a worker heap of 512 MiB holds with a margin (about 162176 triples): a full validation of a store that size can run out of the heap. Set SHACL_WORKER_MAX_OLD_GENERATION_MB to at least 755, or lower SHACL_MAX_DATA_TRIPLES.',
    ]);
    expect(
      heapWarnings({
        SHACL_WORKER_MAX_OLD_GENERATION_MB: '755',
        SHACL_MAX_DATA_TRIPLES: '250000',
      }),
    ).toEqual([]);
    expect(heapWarnings({ SHACL_MAX_DATA_TRIPLES: '347521' })).toHaveLength(1);
    // Above what the largest heap holds, only a lower limit helps.
    expect(workerHeapHolds(65536)).toBe(23_700_864);
    expect(
      heapWarnings({
        SHACL_MAX_DATA_TRIPLES: '23700864',
        SHACL_WORKER_MAX_OLD_GENERATION_MB: '65536',
      }),
    ).toEqual([]);
    expect(heapWarnings({ SHACL_MAX_DATA_TRIPLES: '30000000' })[0]).toMatch(
      /run out of the heap\. Lower SHACL_MAX_DATA_TRIPLES\.$/,
    );
    expect(heapWarnings({ SHACL_MAX_DATA_TRIPLES: '23000000' })[0]).toMatch(
      /Set SHACL_WORKER_MAX_OLD_GENERATION_MB to at least 63600, or lower/,
    );
    expect(
      heapWarnings({ SHACL_WORKER_MAX_OLD_GENERATION_MB: '512', SHACL_MAX_DATA_TRIPLES: '100000' }),
    ).toEqual([]);
  });

  it('refuses a heap that is too small to validate anything', () => {
    expect(() => parseEnv({ ...TEST_ENV, SHACL_WORKER_MAX_OLD_GENERATION_MB: '32' })).toThrow(
      'SHACL_WORKER_MAX_OLD_GENERATION_MB',
    );
  });

  it('reports the heap among the validation limits', () => {
    const config = parseEnv({ ...TEST_ENV, SHACL_WORKER_MAX_OLD_GENERATION_MB: '1024' });
    const service = new CoreValidationService(
      {} as CoreDatasetRepository,
      {} as DatabaseService,
      config,
    );
    expect(service.capabilities().limits).toEqual({
      mutationTimeoutMs: 30000,
      auditTimeoutMs: 300000,
      maxDataTriples: 250000,
      maxReportResults: 1000,
      workerMaxOldGenerationMb: 1024,
    });
  });
});

const EX = 'https://worker-heap.test/';

type Index = Record<string, Record<string, Record<string, null>>>;

/** The keys of the three levels of the indexes of a dataset of `@rdfjs/dataset`, as numbers. */
function indexKeys(dataset: Dataset): number[] {
  const { _graphs } = dataset as unknown as { _graphs: Record<string, Record<string, Index>> };
  return Object.values(_graphs)
    .flatMap((graph) => Object.values(graph))
    .flatMap((index) =>
      Object.entries(index).flatMap(([key, level]) => [
        key,
        ...Object.entries(level).flatMap(([key, terms]) => [key, ...Object.keys(terms)]),
      ]),
    )
    .map(Number);
}

describe('the datasets of the SHACL validation worker', () => {
  // The dataset keys its indexes by the numbers of their terms; under a number below 1,024, V8
  // gives an index an array of elements longer than that number (worker/engine.ts).
  it('number their terms after a start that keeps their indexes sparse', () => {
    const p = factory.namedNode(`${EX}p`);
    const dataset = factory.dataset(
      [0, 1, 2].map((i) =>
        factory.quad(factory.namedNode(`${EX}s${i}`), p, factory.literal(`v${i}`)),
      ),
    );
    // The package's match() makes the dataset of its result through the dataset's constructor.
    const matched = (dataset as unknown as { match(s: null, p: Term): Dataset }).match(null, p);
    for (const each of [dataset, matched]) {
      expect([...each]).toHaveLength(3);
      expect(Math.min(...indexKeys(each))).toBe(TERM_NUMBER_START + 1);
      // The bound of V8's dense elements, whatever the start.
      expect(Math.min(...indexKeys(each))).toBeGreaterThanOrEqual(1024);
    }
  });

  // A full validation holds the whole store in the worker's heap, and workerHeapHolds gives the
  // triples that a heap holds. That holds too when their predicate is the 998th term of the
  // dataset, which has an index under each of its subjects and objects (#283).
  it('hold the triples that workerHeapHolds gives for the heap, with the 998th term of the dataset as predicate', async () => {
    const heap = 256;
    const total = workerHeapHolds(heap);
    const iri = (value: string) => ({ type: 'iri' as const, value });
    const rows: [CoreTriple['subject'], string, CoreTriple['object']][] = [];
    // 332 triples of three terms each are the first 996 terms of the dataset: the next subject is
    // the 997th, and its predicate the 998th.
    for (let i = 0; i < 332; i++) rows.push([iri(`${EX}w${i}`), `${EX}wp${i}`, iri(`${EX}wo${i}`)]);
    const shape: typeof rows = [
      [iri(`${EX}s0`), RDF_TYPE, iri(`${EX}C`)],
      [iri(`${EX}S`), `${SH}targetClass`, iri(`${EX}C`)],
      [iri(`${EX}S`), `${SH}property`, iri(`${EX}P`)],
      [iri(`${EX}P`), `${SH}path`, iri(`${EX}p`)],
      [iri(`${EX}P`), `${SH}minCount`, { type: 'literal', value: '1', datatype: XSD_INTEGER }],
    ];
    for (let i = 0; rows.length < total - shape.length; i++)
      rows.push([
        iri(`${EX}s${i}`),
        `${EX}p`,
        { type: 'literal', value: `v${i}`, datatype: XSD_STRING },
      ]);
    rows.push(...shape);
    const triples = rows.map(([subject, predicate, object], index) => ({
      id: String(index + 1),
      subject,
      predicate: iri(predicate),
      object,
    }));
    expect(triples).toHaveLength(total);

    const service = new CoreValidationService(
      {} as CoreDatasetRepository,
      {} as DatabaseService,
      parseEnv({ ...TEST_ENV, SHACL_WORKER_MAX_OLD_GENERATION_MB: String(heap) }),
    );
    try {
      await expect(service.validate(triples, { audit: true })).resolves.toMatchObject({
        valid: true,
      });
    } finally {
      await service.onModuleDestroy();
    }
  }, 60_000);
});
