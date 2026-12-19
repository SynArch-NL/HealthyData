import { readFileSync } from 'node:fs';

import { beforeAll, describe, expect, it } from 'vitest';

import { LEXICAL_PATTERNS } from '../src/domain/datatypes/lexical-patterns';
import { expectOnly } from './known-violations.helper';
import {
  forbiddenImports,
  literals,
  loadSource,
  longLines,
  optionalInjections,
  patternCopies,
  probedCollaborators,
  type Source,
  sqlOutsideAdapters,
  unescapedErrorsInLogs,
  workerProgram,
} from './source-rules.helper';

// Rules of AGENTS.md that the code of src/ can be checked for without running it (#154). The violations
// that src/ has today are listed, each under the issue that removes it (known-violations.helper.ts).

const SHACL = 'src/validation/shacl';
const DB = 'src/infrastructure/db/database.service.ts';
const TLS = 'src/infrastructure/tls/tls-context.service.ts';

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

  it('a constructor parameter of an injectable is optional only with @Optional()', () => {
    expect(optionalInjections(source)).toEqual([]);
  });

  it('no code asks whether an injected collaborator has a method of its class', () => {
    expect(probedCollaborators(source)).toEqual([]);
  });

  it('the SHACL, RDF and XSD namespaces are each declared once', () => {
    const copies = (file: string, ...names: string[]) =>
      names.map((name) => `${SHACL}/${file}: ${name}`);
    expectOnly(namespaces(source), {
      accepted: {
        'src/domain/rdf/rdf-datatype-registry.ts: rdf:': 'the declaration',
        'src/domain/rdf/rdf-datatype-registry.ts: xsd:': 'the declaration',
        [`${SHACL}/shacl.constants.ts: sh:`]: 'the declaration',
      },
      known: {
        '#141': [
          ...copies(
            'core-dataset.ts',
            'sh:',
            'rdf:first',
            'rdf:nil',
            'rdf:rest',
            'rdf:type',
            'xsd:string',
          ),
          ...copies('core-incremental.ts', 'xsd:string'),
          ...copies('core-read-patterns.ts', 'sh:', 'rdf:'),
          ...copies('core-validation.service.ts', 'sh:', 'rdf:', 'xsd:'),
          ...copies(
            'core-worker-source.ts',
            'sh:',
            'rdf:',
            'xsd:',
            'xsd:boolean',
            'xsd:integer',
            'xsd:string',
            'xsd:string',
            'xsd:string',
          ),
          ...copies('shacl-node-kind.ts', 'sh:'),
          ...copies('shacl.constants.ts', 'rdf:type'),
          ...copies(
            'shape.repository.ts',
            'rdf:first',
            'rdf:nil',
            'rdf:nil',
            'rdf:rest',
            'rdf:rest',
          ),
        ],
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
      known: {
        '#88': [
          `${DB}: "PostgreSQL rollback failed…" with rollbackError.stack`,
          `${DB}: "Cannot connect with the replaced database TLS files…; keeping the curr" with error.message, error`,
          `${DB}: "Cannot load the replaced database TLS files; keeping the current pool…" with error.message, error`,
          `${DB}: "Ending a database pool failed: …" with error.message, error`,
          `${DB}: "Reloading the database TLS files failed: …" with error.message, error`,
          // The callback that watchFiles gives its warnings to.
          `${DB}: "message" with error.message, error`,
        ],
        '#214': [
          `${TLS}: "Cannot apply the replaced TLS certificate; keeping the current one: …" with error.message, error`,
          `${TLS}: "Cannot load the replaced TLS certificate; still serving … (valid until" with error.message, error`,
          `${TLS}: "Cannot watch … (…); checking every … s" with error.message, error`,
          `${TLS}: "Watching … failed (…); checking every … s" with error.message`,
          'src/main.ts: "message" with error.stack, error.message, error',
        ],
      },
      accepted: {
        'src/common/filters/all-exceptions.filter.ts: "Unhandled exception on … …: …" with exception, message, exception.message':
          "only an error that is no HttpException and has a status of 500 or above reaches that line, so its message is always 'Internal server error'",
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
    // Lines of the program of a worker, and whether the check of the line width sees them.
    const PROGRAM_LINES: ReadonlyArray<readonly [line: string, seen: boolean]> = [
      ['const a = ${JSON.stringify(SHACL_CORE_PARAMETERS)};', false],
      [`const b = 1; // ${'c'.repeat(100)}`, true],
      [`// ${'d'.repeat(98)}`, true],
      [`const c = [${'1, '.repeat(40)}1];`, true],
      [`const d = '${'e'.repeat(120)}';`, false],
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
      'src/api/logs.sample.ts': `
        import { ConsoleLogger, Logger } from '@nestjs/common';
        import { boundedText, escapeLogText, stackForLog } from '../common/log-text';
        const logger = new Logger('Sample');
        const text = (error: unknown): string => { if (error instanceof Error) return error.message; return 'unknown'; };
        const line = (name: string, ...values: string[]): string => name + ': ' + values.join();
        const run = (warn: (message: string) => void, error: Error): void => warn('b ' + error.message);
        function report(value: string): void { logger.warn(\`c \${value}\`); }
        export function violations(error: Error, unknownError: unknown): void {
          logger.error(\`a \${error.message}\`);
          run((message) => logger.warn(message), error);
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
        'error texts in logs',
        unescapedErrorsInLogs,
        [
          '"a …" with error.message',
          '"message" with error.message',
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

    it('line width', () => {
      expect(longLines(withSamples, 100).filter((found) => found.includes('width.sample'))).toEqual(
        WIDE_LINES.filter(([, seen]) => seen)
          .map(([line]) => `src/api/width.sample.ts: ${line.trim().slice(0, 60)}`)
          .sort(),
      );
    });

    it('the program of the worker is found in src', () => {
      expect(workerProgram(source)?.statements.length).toBeGreaterThan(0);
    });

    it('line width in the program of the worker', () => {
      const worker = 'src/validation/shacl/core-worker-source.ts';
      const program = PROGRAM_LINES.map(([line]) => line).join('\n');
      const sample = loadSource(
        {
          [worker]: `export const pattern = String.raw\`\\d+\`;\nexport const coreWorkerSource = String.raw\`\n${program}\n\`;\n`,
        },
        source,
      );
      expect(longLines(sample, 100).filter((found) => found.startsWith(worker))).toEqual(
        PROGRAM_LINES.filter(([, seen]) => seen)
          .map(([line]) => `${worker} (the program of the worker): ${line.trim().slice(0, 60)}`)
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
