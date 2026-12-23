import { readdirSync, readFileSync } from 'node:fs';

import { beforeAll, describe, expect, it } from 'vitest';

import { LEXICAL_PATTERNS } from '../src/domain/datatypes/lexical-patterns';
import { expectOnly } from './known-violations.helper';
import {
  forbiddenImports,
  literals,
  loadedModules,
  loadSource,
  longLines,
  optionalInjections,
  patternCopies,
  probedCollaborators,
  type Source,
  spreadsIntoPush,
  sqlOutsideAdapters,
  unescapedErrorsInLogs,
} from './source-rules.helper';

// Rules of AGENTS.md that the code of src/ can be checked for without running it (#154). The violations
// that src/ has today are listed, each under the issue that removes it (known-violations.helper.ts).

const SHACL = 'src/validation/shacl';
const WORKER = `${SHACL}/worker/main.ts`;
const DB = 'src/infrastructure/db/database.service.ts';

const NAMESPACES: Record<string, string> = {
  'http://www.w3.org/ns/shacl#': 'sh:',
  'http://www.w3.org/1999/02/22-rdf-syntax-ns#': 'rdf:',
  'http://www.w3.org/2001/XMLSchema#': 'xsd:',
};
/** The namespace IRIs in the literals of src/, also as the start of a longer IRI, written with their prefix. */
const namespaces = (source: Source) =>
  literals(
    source,
    /http:\/\/www\.w3\.org\/(?:ns\/shacl|1999\/02\/22-rdf-syntax-ns|2001\/XMLSchema)#\w*/g,
  ).map((line) => line.replace(/http:.*#/, (namespace) => NAMESPACES[namespace]!));
const integerLimits = (source: Source) =>
  literals(
    source,
    /(?<!\d)(?:32767|32768|2147483647|2147483648|9223372036854775807|9223372036854775808)(?!\d)/g,
  );
const advisoryLocks = (source: Source) => literals(source, /pg_\w*advisory\w*|184702/g);
const LEXICAL = 'src/domain/datatypes/lexical-patterns.ts';
const lexicalCopies = (source: Source) => patternCopies(source, LEXICAL_PATTERNS, LEXICAL);
/** The width of a line in the form of the formatter. */
const WIDTH = (
  JSON.parse(readFileSync('biome.json', 'utf8')) as { formatter: { lineWidth: number } }
).formatter.lineWidth;

describe('The rules for the code of src/', () => {
  let source: Source;
  beforeAll(() => {
    source = loadSource();
  }, 60_000);

  it('a layer imports only what it may', () => {
    expect(forbiddenImports(source)).toEqual([]);
  });

  it('SQL is in repositories and adapters', () => {
    expect(sqlOutsideAdapters(source)).toEqual([]);
  });

  // The validation process runs its program and none of HD around it. A value import of Nest, pg or
  // the database code would load them into the process, whose memory counts against its heap limit
  // (SHACL_WORKER_MAX_OLD_GENERATION_MB). A module that it newly loads is added here.
  it('the validation process loads only its program, the files it shares and the packages of the engine', () => {
    expect(loadedModules(source, WORKER)).toEqual([
      '@rdfjs/data-model',
      '@rdfjs/dataset',
      '@rdfjs/to-ntriples',
      'grapoi',
      'node:crypto',
      'ret',
      'shacl-engine',
      'shacl-engine/lib/Context.js',
      'shacl-engine/lib/Shape.js',
      'shacl-engine/lib/compareTerms.js',
      'src/domain/invalid-value.error.ts',
      'src/domain/lexical/uri.ts',
      'src/domain/rdf/rdf-namespaces.ts',
      `${SHACL}/rdf-list.ts`,
      `${SHACL}/shacl-constructs.ts`,
      `${SHACL}/shacl.constants.ts`,
      `${SHACL}/worker/engine.ts`,
      WORKER,
      `${SHACL}/worker/paths.ts`,
      `${SHACL}/worker/report.ts`,
      `${SHACL}/worker/shapes.ts`,
      `${SHACL}/worker/validate.ts`,
    ]);
  });

  it('a constructor parameter of an injectable is optional only with @Optional()', () => {
    expect(optionalInjections(source)).toEqual([]);
  });

  it('no code asks whether an injected collaborator has a method of its class', () => {
    expect(probedCollaborators(source)).toEqual([]);
  });

  it('the SHACL, RDF and XSD namespaces are each declared once', () => {
    expectOnly(namespaces(source), {
      accepted: {
        'src/domain/rdf/rdf-namespaces.ts: rdf:': 'the declaration',
        'src/domain/rdf/rdf-namespaces.ts: xsd:': 'the declaration',
        [`${SHACL}/shacl.constants.ts: sh:`]: 'the declaration',
      },
    });
  });

  it('the key of the validation lock is declared once', () => {
    expect(advisoryLocks(source)).toEqual([
      `${SHACL}/core-dataset.ts: 184702`,
      `${SHACL}/core-dataset.ts: pg_advisory_xact_lock`,
    ]);
  });

  it('the limits of the bounded integer types are each declared once', () => {
    const ranges = [
      '32768',
      '32767',
      '2147483648',
      '2147483647',
      '9223372036854775808',
      '9223372036854775807',
    ];
    expectOnly(integerLimits(source), {
      accepted: {
        ...Object.fromEntries(
          ranges.map((limit) => [
            `src/domain/lexical/integer-ranges.ts: ${limit}`,
            'the declaration',
          ]),
        ),
        [`${DB}: 2147483647`]: 'the largest value of a PostgreSQL setting, not of xsd:int',
        'src/validation/database-id.validator.ts: 9223372036854775807':
          'the largest OneDB id, not a value of xsd:long',
      },
    });
  });

  // The lexical forms of the literal datatypes, which the parse of each datatype checks (#140).
  it('the lexical forms of the literal datatypes are each declared once', () => {
    expect(lexicalCopies(source)).toEqual([]);
  });

  it('a line is longer than the width of the formatter only for a string, a template or a regular expression', () => {
    expect(longLines(source, WIDTH)).toEqual([]);
  });

  it('a log line has the text of an error only through escapeLogText or stackForLog', () => {
    expectOnly(unescapedErrorsInLogs(source), {
      accepted: {
        'src/common/filters/all-exceptions.filter.ts: "Unhandled exception on … …: …" with exception, message, exception.message':
          "only an error that is no HttpException and has a status of 500 or above reaches that line, so its message is always 'Internal server error'",
      },
    });
  });

  // A list without a bound is added to an array with a loop: a spread into push passes each of its
  // elements as an argument, and V8 refuses a call with more than about 125,000 (#300).
  it('a list is spread into push only with a bound', () => {
    expectOnly(spreadsIntoPush(source), {
      known: {
        // The worker's results: #302 changes how the worker collects them.
        '#302': [
          `${SHACL}/worker/validate.ts: ...(await validator.validate({ dataset: data })).results`,
          `${SHACL}/worker/validate.ts: ...(await validator.validate({ dataset: data, terms: targets }, [shape`,
        ],
      },
    });
  });

  // The lists above show that a check sees what src/ has today; these samples, that it keeps seeing each
  // form of a violation when its list is empty, and leaves alone what only looks like one.
  describe('see a violation in new code', () => {
    const STATEMENTS = [
      'SELECT 1',
      'INSERT INTO t VALUES ($1)',
      'UPDATE "t" SET "a" = 1',
      'UPDATE t AS u SET "a" = 1',
      'DELETE FROM t',
      'MERGE INTO t',
      'TRUNCATE t',
      'LOCK TABLE t',
      'CREATE TABLE t',
      'ALTER TABLE t',
      'DROP INDEX t',
      'SET LOCAL a TO 1',
      'SET ROLE a',
      'SET statement_timeout = 1',
      'WITH "a" AS',
      'WITH RECURSIVE "a" AS',
      'BEGIN',
      'COMMIT',
      'ROLLBACK',
      'SAVEPOINT a',
      'START TRANSACTION',
      "nextval(pg_get_serial_sequence('t', 'id'))",
      ...['FROM', 'JOIN', 'INTO', 'WHERE', 'AND', 'ON', 'ORDER BY', 'GROUP BY'].map(
        (clause) => `x ${clause} "t"`,
      ),
      'select 1',
      'insert into t',
      'update t set a = 1',
      'delete from t',
      'truncate t',
    ];
    const NO_STATEMENTS = [
      'Select a value from the list',
      'Cannot update the set',
      'delete',
      'where and from',
      'commit',
      'rollback',
      'The write is kept after COMMIT',
    ];
    // Lines of a sample, and whether the check of the line width sees them.
    const WIDE_LINES: ReadonlyArray<readonly [line: string, seen: boolean]> = [
      [`// ${'x'.repeat(97)}`, false],
      [`// ${'x'.repeat(98)}`, true],
      [`/** ${'doc '.repeat(30)}*/`, true],
      [`export function f(): string {`, false],
      [`  // ${'comment '.repeat(13)}`, true],
      [`  return '${'text '.repeat(30)}';`, false],
      [`}`, false],
      [
        `export const b = (a: string) => \`${'text '.repeat(20)}\${a}${'text '.repeat(10)}\`;`,
        false,
      ],
      [`export const c = /${'x'.repeat(100)}/;`, false],
      [`export const g = '${'a'.repeat(95)}'; // ${'b'.repeat(10)}`, true],
      [`/* c */ export const h = '${'a'.repeat(100)}';`, false],
      // The string inside the template counts once: 136 characters are left, not 76.
      [`export const i = \`a\${'${'z'.repeat(58)}'}b\` + [${'1, '.repeat(35)}1].length;`, true],
      [
        `export const e = (a: string) => \`\${a.split('').map((x) => \`\${x}\`).join('${'-'.repeat(60)}')}\`;`,
        false,
      ],
      [`export const d = [${'1, '.repeat(40)}1];`, true],
      // A comment after a comma, which is no node of its own.
      [`export const j = [`, false],
      [`  '${'a'.repeat(95)}', // ${'b'.repeat(10)}`, true],
      [`];`, false],
    ];
    const SAMPLES: Record<string, string> = {
      'src/api/width.sample.ts': WIDE_LINES.map(([line]) => line).join('\n'),
      'src/domain/sample.ts': `
        import type { A } from '../infrastructure/onedb-triples/triple.types';
        export { B } from '../common/log-text';
        export type C = import('../validation/env.schema').AppConfig;
        export const d = () => import('../auth/public.decorator');
        import { e } from '@nestjs/common';
        import { f } from './rdf/rdf-language-tag';
        import { Pool } from 'pg';
        import h = require('../app.setup');
        const i = require('../main');
        import '..';
        // import { g } from '../api/health/health.module';`,
      'src/domain/rdf/sample.ts': "import '..';",
      'src/config/sample.ts': `
        import type { A } from '../auth/client-auth.guard';
        export type B = import('../common/log-text').Escaped;
        const c = require('../infrastructure/db/database.service');
        import { d } from '../domain/rdf/rdf-language-tag';
        import { e } from './env.schema';`,
      'src/common/sample.ts': `
        import { a } from '../auth/auth.module';
        import type { B } from '../infrastructure/db/database.service';
        import { c } from '../config/env.schema';
        import { d } from '../domain/rdf/rdf-language-tag';
        import { e } from './log-text';`,
      'src/infrastructure/sample.ts': `
        import { a } from '../api';
        import { b } from '../auth/request-context';
        export const c = 'SELECT 2';`,
      'src/infrastructure/db/sample.ts': `
        import { a } from '../../auth/request-context';
        import { b } from '../../api/health/health.module';
        import { c } from '../../common/log-text';`,
      'src/auth/sample.ts': `
        import { a } from '../infrastructure/db/sql-state.util';
        import { b } from '../infrastructure/tls/tls.module';`,
      'src/api/sql.sample.ts': `
        export const a = (table: string) => \`
          update "\${table}" set "id" = 1\`;
        export const b = 'INSERT ' + 'INTO "Triples" VALUES ($1)';
        export const c = (a: string, b: string) => \`\${a} ORDER BY "id" \${b}\`;
        // SELECT 2
        export const texts = ${JSON.stringify([...STATEMENTS, ...NO_STATEMENTS])};`,
      'src/api/injection.sample.ts': `
        import { Inject, Injectable, Optional } from '@nestjs/common';
        import { TripleService } from '../infrastructure/onedb-triples/triple.service';
        @Injectable()
        export class Sample {
          constructor(
            @Inject(TripleService) private readonly a?: TripleService,
            @Inject(TripleService) private readonly b: TripleService | undefined,
            @Inject(TripleService) private readonly c: TripleService = undefined as never,
            @Optional() @Inject(TripleService) private readonly d?: TripleService,
            @Inject(TripleService) private readonly e: TripleService,
          ) {
            void (e as Partial<TripleService>).planInserts;
          }
          probe(socket: TripleService) {
            const service = this.e;
            return [(this.e as Partial<TripleService>).planInserts, (service as unknown as Partial<TripleService>).planInserts, (socket as Partial<TripleService>).planInserts, (this.e as Partial<TripleService> | undefined)?.planInserts];
          }
        }
        export class Plain {
          constructor(readonly service: TripleService, readonly limit = 1, readonly name?: string) { void (service as Partial<TripleService>).planInserts; }
        }`,
      'src/api/constants.sample.ts': `
        export const a = 'http://www.w3.org/ns/shacl#';
        export const b = (name: string) => \`<http://www.w3.org/2001/XMLSchema#\${name}>\`;
        export const c = "WHERE p = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type'";
        export const d = [2_147_483_647, 0x7fff, -9223372036854775808n, 0x7fff_ffffn, 'at most 32767', 132767];
        export const e = 'SELECT pg_try_advisory_lock(184702, 2)';
        export const f = (name: string) => \`\${name} 32768 \${name} 32768\`;
        // http://www.w3.org/ns/shacl# and 32768`,
      'src/api/patterns.sample.ts': `
        export const a = /^[+-]?\\d+$/;
        export const b = new RegExp('^(?:true|false|1|0)$', 'i');
        export const c = String.raw\`\\d{4}-\\d{2}-\\d{2}T\\d{2}\`;
        export const d = /^\\d+$/;
        export const e = '[+-]?(?:\\\\d+(?:\\\\.\\\\d*)?|\\\\.\\\\d+)';
        export const f = new RegExp(\`^\\\\d{2}:\\\\d{2}:\\\\d{2}(?:\\\\.\\\\d{1,6})?$\`);`,
      'src/api/spreads.sample.ts': `
        export function f(a: number[], b: number[], c?: number[]): number[] {
          a.push(...b);
          a.push(1, ...b.map((x) => x + 1));
          c?.push(
            ...a,
          );
          a.push(b.length);
          return [...a, ...b];
        }`,
      'src/api/logs.sample.ts': `
        import { ConsoleLogger, Logger } from '@nestjs/common';
        import { boundedText, escapeLogText, stackForLog } from '../common/log-text';
        const logger = new Logger('Sample');
        const text = (error: unknown): string => { if (error instanceof Error) return error.message; return 'unknown'; };
        const line = (name: string, ...values: string[]): string => name + ': ' + values.join();
        const run = (warn: (message: string) => void, error: Error): void => warn('b ' + error.message);
        const relay = (warn: (message: string) => void, error: Error): void => run(warn, error);
        function report(value: string): void { logger.warn(\`c \${value}\`); }
        export function violations(error: Error, unknownError: unknown): void {
          logger.error(\`a \${error.message}\`);
          run((message) => logger.warn(message), error);
          relay((relayed) => logger.warn(relayed), error);
          report(error.message);
          logger.error('d', error.stack);
          logger.log(\`e \${String(unknownError)}\`);
          logger.warn(\`f \${error}\`);
          logger.warn(text(unknownError));
          let later = '';
          later = line('h', error.message);
          logger.debug(later);
          const { message: own } = error;
          logger.verbose(\`i \${own}\`);
          logger.error('j ' + (unknownError as { message?: string }).message);
          logger.fatal(\`k \${boundedText(error.message)}\`);
          console.error('l', error);
          logger.warn(['m', error.message].join(' '));
          new ConsoleLogger('Sample').warn({ text: error.message });
          logger.log('q', 'context', error.message ?? '', error.stack || '', error.message);
          logger.error('r ' + line('r', 'r', line('r', error.message)));
          logger.error('s ' + escapeLogText(error.stack ?? '', true));
          console.info('t', state.last);
        }
        const state = { last: '' };
        export function remember(error: Error): void { state.last += error.message; }
        export function lists(errors: Error[]): void {
          logger.error('u ' + errors.map((error) => error.message).join());
          logger.error('v ' + errors.map(text).join());
          logger.error('w ' + errors.join());
          logger.error('x ' + errors.map(({ message }) => message).join());
          const texts: string[] = [];
          for (const error of errors) texts.push(error.message);
          for (const later of texts) console.trace('y', later);
        }
        export async function settled(result: Promise<string>): Promise<void> {
          logger.error('z ' + await result.catch((error: unknown) => text(error)));
        }
        export function disguised(error: Error): void {
          function stackForLog(value: Error): string { return value.stack ?? ''; }
          logger.error('A', stackForLog(error));
        }
        const shown = (value: unknown): string => String(value);
        export function fine(error: Error, errors: Error[], status: number): void {
          console.log();
          logger.error(\`n \${shown(status)} \${[status, error.message].map((part) => escapeLogText(String(part))).join()}\`, errors.map(stackForLog).join());
          logger.error(\`n \${escapeLogText(boundedText(error.message))}\`, stackForLog(error));
          logger.error('q', stackForLog(error, 4096));
          logger.error(\`o \${line('status', String(status))} \${error.message.length} \${error.name}\`);
          const escaped = escapeLogText(text(error));
          logger.error(\`p \${escaped}\`);
          new Map([['error', error.message]]).get('error');
        }`,
    };
    let withSamples: Source;
    beforeAll(() => {
      withSamples = loadSource(SAMPLES, source);
    }, 60_000);
    const inSamples = (find: (source: Source) => string[]) =>
      find(withSamples).filter((found) => found.includes('sample'));

    it.each<[string, (source: Source) => string[], string[]]>([
      [
        'layers',
        forbiddenImports,
        [
          'src/auth/sample.ts imports src/infrastructure/db/sql-state.util',
          'src/common/sample.ts imports src/auth/auth.module',
          'src/common/sample.ts imports src/infrastructure/db/database.service',
          'src/config/sample.ts imports src/auth/client-auth.guard',
          'src/config/sample.ts imports src/common/log-text',
          'src/config/sample.ts imports src/infrastructure/db/database.service',
          'src/domain/sample.ts imports @nestjs/common',
          'src/domain/sample.ts imports pg',
          'src/domain/sample.ts imports src',
          'src/domain/sample.ts imports src/app.setup',
          'src/domain/sample.ts imports src/auth/public.decorator',
          'src/domain/sample.ts imports src/common/log-text',
          'src/domain/sample.ts imports src/infrastructure/onedb-triples/triple.types',
          'src/domain/sample.ts imports src/main',
          'src/domain/sample.ts imports src/validation/env.schema',
          'src/infrastructure/db/sample.ts imports src/api/health/health.module',
          'src/infrastructure/db/sample.ts imports src/auth/request-context',
          'src/infrastructure/sample.ts imports src/api',
        ],
      ],
      [
        'optional injections',
        optionalInjections,
        ['a', 'b', 'c'].map((name) => `src/api/injection.sample.ts: Sample.${name}`),
      ],
      [
        'probed collaborators',
        probedCollaborators,
        [
          'e as Partial<TripleService>',
          'service as unknown as Partial<TripleService>',
          'this.e as Partial<TripleService>',
          'this.e as Partial<TripleService> | undefined',
        ].map((cast) => `src/api/injection.sample.ts: ${cast}`),
      ],
      [
        'namespaces',
        namespaces,
        ['rdf:type', 'sh:', 'xsd:'].map((name) => `src/api/constants.sample.ts: ${name}`),
      ],
      [
        'integer limits',
        integerLimits,
        ['2147483647', '2147483647', '32767', '32767', '32768', '32768', '9223372036854775808'].map(
          (limit) => `src/api/constants.sample.ts: ${limit}`,
        ),
      ],
      [
        'lexical forms',
        lexicalCopies,
        ['boolean', 'date', 'decimal', 'integer', 'time'].map(
          (name) => `src/api/patterns.sample.ts: ${name}`,
        ),
      ],
      [
        'advisory locks',
        advisoryLocks,
        ['184702', 'pg_try_advisory_lock'].map((name) => `src/api/constants.sample.ts: ${name}`),
      ],
      [
        'spreads into push',
        spreadsIntoPush,
        ['...a', '...b', '...b.map((x) => x + 1)'].map(
          (spread) => `src/api/spreads.sample.ts: ${spread}`,
        ),
      ],
      [
        'error texts in logs',
        unescapedErrorsInLogs,
        [
          '"a …" with error.message',
          '"message" with error.message',
          '"relayed" with error.message',
          '"c …" with error.message',
          '"d" with error.stack',
          '"e …" with unknownError',
          '"f …" with error',
          '"text(unknownError)" with error.message',
          '"later" with error.message',
          '"i …" with error.message',
          '"j …" with (unknownError as { message?: string }).message',
          '"k …" with error.message',
          '"l" with error',
          `"['m', error.message].join(' ')" with error.message`,
          '"{ text: error.message }" with error.message',
          '"q" with error.message, error.stack, error.message',
          '"r …" with error.message',
          '"s …" with error.stack',
          '"t" with error.message',
          '"u …" with error.message',
          '"v …" with error.message',
          '"w …" with errors',
          '"x …" with { message }.message',
          '"y" with error.message',
          '"z …" with error.message',
          '"A" with value.stack',
        ].map((found) => `src/api/logs.sample.ts: ${found}`),
      ],
    ])('%s', (_rule, find, expected) => {
      expect(inSamples(find).sort()).toEqual([...expected].sort());
    });

    it('modules that the validation process loads', () => {
      const worker = `${SHACL}/worker`;
      const withWorker = loadSource(
        {
          [WORKER]: `${readFileSync(WORKER, 'utf8')}
            import type { A } from './types.sample';
            import { type B } from './types.sample';
            import { C } from './types.sample';
            import type T = require('./types.sample');
            export type { A as D } from './types.sample';
            export { type B as E, C as F } from './types.sample';
            export type G = import('./types.sample').A;
            import { v } from './values.sample';
            import { type M, m } from './mixed.sample';
            import './effects.sample';
            export * from './reexported.sample';
            import q = require('./required.sample');
            const p = require('pg');
            export const z = () => import('zod');
            export const used: [A, B, C, M, T.A] | undefined = undefined;
            void [v, m, p, q];`,
          [`${worker}/types.sample.ts`]:
            'export interface A {} export type B = string; export interface C {} export const unused = 1;',
          [`${worker}/values.sample.ts`]: "import { d } from './deep.sample'; export const v = d;",
          [`${worker}/deep.sample.ts`]: 'export const d = 1;',
          [`${worker}/mixed.sample.ts`]: 'export interface M {} export const m = 1;',
          [`${worker}/effects.sample.ts`]: 'export {};',
          [`${worker}/reexported.sample.ts`]: 'export const r = 1;',
          [`${worker}/required.sample.ts`]: 'export const q = 1;',
        },
        source,
      );
      const before = loadedModules(source, WORKER);
      expect(
        loadedModules(withWorker, WORKER).filter((module) => !before.includes(module)),
      ).toEqual(
        [
          'pg',
          'zod',
          ...['deep', 'effects', 'mixed', 'reexported', 'required', 'values'].map(
            (name) => `${worker}/${name}.sample.ts`,
          ),
        ].sort(),
      );
    }, 60_000);

    it('line width', () => {
      expect(longLines(withSamples, 100).filter((found) => found.includes('width.sample'))).toEqual(
        WIDE_LINES.filter(([, seen]) => seen)
          .map(([line]) => `src/api/width.sample.ts: ${line.trim().slice(0, 60)}`)
          .sort(),
      );
    });

    it('SQL', () => {
      expect(
        inSamples(sqlOutsideAdapters).filter((found) => !found.includes('constants.sample')),
      ).toEqual(
        [
          'src/infrastructure/sample.ts: SELECT 2',
          ...[
            ...STATEMENTS,
            'update "…" set "id" = 1',
            'INSERT INTO "Triples" VALUES ($1)',
            '… ORDER BY "id" …',
          ].map((found) => `src/api/sql.sample.ts: ${found}`),
        ].sort(),
      );
    });
  });
});

// A spec file takes its certificates from test-certificates.helper.ts and starts HD's application on
// the test database through test-app.helper.ts, so that a fix in either lands in every suite (#144).
describe('The spec files and the shared test helpers', () => {
  const specFiles = readdirSync('tests', { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.(?:e2e-)?spec\.ts$/.test(file))
    .map((file) => `tests/${file.replaceAll('\\', '/')}`)
    .sort();
  const offending = (test: (text: string) => boolean) =>
    specFiles.filter((file) => test(readFileSync(file, 'utf8')));

  // The command as a string of its own, at the start of a command line or after a path, and the
  // option of a self-signed certificate.
  const OPENSSL = /['"`](?:[^'"`\n]*[/\\])?openssl(?:\.exe)?(?:\s|['"`])|['"`]-x509['"`]/;

  it('no spec file runs openssl itself', () => {
    expect(offending((text) => OPENSSL.test(text))).toEqual([]);
  });

  it('no spec file creates an application on the test database itself', () => {
    expect(
      offending(
        (text) =>
          /\b(?:createNestApplication[<(]|NestFactory\.create\b)/.test(text) &&
          /\b(?:ensureOneDbTestDatabase|configureOneDbTestEnv)\(\)/.test(text),
      ),
    ).toEqual([]);
  });
});
