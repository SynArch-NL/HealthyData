import { beforeAll, describe, expect, it } from 'vitest';

import {
  forbiddenImports, literals, loadSource, optionalInjections, probedCollaborators, type Source, sqlOutsideAdapters, unescapedErrorsInLogs,
} from './source-rules.helper';

// Rules of AGENTS.md that the code of src/ can be checked for without running it (#154). The violations
// that src/ has today are listed with the issue that removes them. Any other one fails, and so does a
// listed one that is gone: its line goes with it, so the lists only get shorter.

/** What a check may find: `known` violations under their issue, and findings `accepted` for the reason given. */
interface Expected {
  known?: Record<string, string[]>;
  accepted?: Record<string, string>;
}

/** The lines of `lines` that `other` lacks; a line that occurs twice counts twice. */
function without(lines: readonly string[], other: readonly string[]): string[] {
  const rest = [...other];
  return lines.filter((line) => {
    const index = rest.indexOf(line);
    if (index >= 0) rest.splice(index, 1);
    return index < 0;
  });
}

function expectOnly(found: string[], { known = {}, accepted = {} }: Expected): void {
  const expected = [...Object.values(known).flat(), ...Object.keys(accepted)];
  expect({ newViolations: without(found, expected), listedButGone: without(expected, found) }).toEqual({ newViolations: [], listedButGone: [] });
}

const NO_ISSUE = 'no issue yet';
const SHACL = 'src/validation/shacl';
const DB = 'src/infrastructure/db/database.service.ts';
const TLS = 'src/infrastructure/tls/tls-context.service.ts';

const NAMESPACES: Record<string, string> = {
  'http://www.w3.org/ns/shacl#': 'sh:', 'http://www.w3.org/1999/02/22-rdf-syntax-ns#': 'rdf:', 'http://www.w3.org/2001/XMLSchema#': 'xsd:',
};
/** The namespace IRIs in the literals of src/, also as the start of a longer IRI, written with their prefix. */
const namespaces = (source: Source) =>
  literals(source, /http:\/\/www\.w3\.org\/(?:ns\/shacl|1999\/02\/22-rdf-syntax-ns|2001\/XMLSchema)#\w*/g)
    .map((line) => line.replace(/http.*#/, (namespace) => NAMESPACES[namespace]!));
const integerLimits = (source: Source) => literals(source, /(?<!\d)(?:32767|32768|2147483647|2147483648|9223372036854775807|9223372036854775808)(?!\d)/g);
const advisoryLocks = (source: Source) => literals(source, /pg_\w*advisory\w*|184702/g);

describe('The rules for the code of src/', () => {
  let source: Source;
  beforeAll(() => {
    source = loadSource();
  }, 60_000);

  it('a layer imports only what it may', () => {
    expectOnly(forbiddenImports(source), {
      known: {
        '#143': [
          // Nest exceptions: #143 moves them out or records why they stay.
          'src/domain/lexical/date-time.ts imports @nestjs/common',
          'src/domain/lexical/uri.ts imports @nestjs/common',
          'src/domain/rdf/rdf-datatype-registry.ts imports @nestjs/common',
          'src/domain/rdf/rdf-term-renderer.ts imports src/infrastructure/onedb-triples/triple.types',
          'src/domain/rdf/rdf-term-semantics.ts imports src/infrastructure/onedb-triples/triple.types',
          'src/domain/rdf/rdf-term-semantics.ts imports src/infrastructure/onedb-values/one-db-value.types',
          // The configuration token and its provider are in the database module.
          'src/auth/audit.interceptor.ts imports src/infrastructure/db/database.constants',
          'src/auth/auth.module.ts imports src/infrastructure/db/database.module',
          'src/auth/client-authenticator.ts imports src/infrastructure/db/database.constants',
          'src/auth/pre-parsing-authentication.ts imports src/infrastructure/db/database.constants',
          'src/infrastructure/db/database.service.ts imports src/auth/request-context',
        ],
      },
    });
  });

  it('SQL is in repositories and adapters', () => {
    expectOnly(sqlOutsideAdapters(source), {
      known: { '#143': ['src/infrastructure/onedb-triples/triple.service.ts: DELETE FROM "Triples" WHERE "id" = ANY($1::bigint[])'] },
    });
  });

  it('a constructor parameter of an injectable is optional only with @Optional()', () => {
    expectOnly(optionalInjections(source), {
      known: {
        '#139': [
          'src/infrastructure/onedb-triples/triple.service.ts: TripleService.core',
          `${SHACL}/subject-shape-validation.service.ts: SubjectShapeValidationService.core`,
        ],
      },
    });
  });

  it('no code asks whether an injected collaborator has a method of its class', () => {
    expectOnly(probedCollaborators(source), {
      known: {
        '#139': [
          'src/infrastructure/onedb-triples/triple.service.ts: this.valueStorageService as Partial<ValueStorageService>',
          `${SHACL}/shape.repository.ts: this.valueReadService as Partial<ValueReadService>`,
        ],
      },
    });
  });

  it('the SHACL, RDF and XSD namespaces are each declared once', () => {
    const copies = (file: string, ...names: string[]) => names.map((name) => `${SHACL}/${file}: ${name}`);
    expectOnly(namespaces(source), {
      accepted: {
        'src/domain/rdf/rdf-datatype-registry.ts: rdf:': 'the declaration',
        'src/domain/rdf/rdf-datatype-registry.ts: xsd:': 'the declaration',
        [`${SHACL}/shacl.constants.ts: sh:`]: 'the declaration',
      },
      known: {
        '#141': [
          ...copies('core-dataset.ts', 'sh:', 'rdf:first', 'rdf:nil', 'rdf:rest', 'rdf:type', 'xsd:string'),
          ...copies('core-incremental.ts', 'xsd:string'),
          ...copies('core-read-patterns.ts', 'sh:', 'rdf:'),
          ...copies('core-validation.service.ts', 'sh:', 'rdf:', 'xsd:'),
          ...copies('core-worker-source.ts', 'sh:', 'rdf:', 'xsd:', 'xsd:', 'xsd:boolean', 'xsd:integer', 'xsd:string', 'xsd:string', 'xsd:string'),
          ...copies('shacl-node-kind.ts', 'sh:'),
          ...copies('shacl.constants.ts', 'rdf:type'),
          ...copies('shape.repository.ts', 'rdf:first', 'rdf:nil', 'rdf:nil', 'rdf:rest', 'rdf:rest'),
        ],
      },
    });
  });

  it('the key of the validation lock is declared once', () => {
    expect(advisoryLocks(source)).toEqual([`${SHACL}/core-dataset.ts: 184702`, `${SHACL}/core-dataset.ts: pg_advisory_xact_lock`]);
  });

  it('the limits of the bounded integer types are each declared once', () => {
    const ranges = ['32768', '32767', '2147483648', '2147483647', '9223372036854775808', '9223372036854775807'];
    expectOnly(integerLimits(source), {
      accepted: {
        ...Object.fromEntries(ranges.map((limit) => [`src/domain/lexical/integer-ranges.ts: ${limit}`, 'the declaration'])),
        [`${DB}: 2147483647`]: 'the largest value of a PostgreSQL setting, not of xsd:int',
        'src/validation/database-id.validator.ts: 9223372036854775807': 'the largest OneDB id, not a value of xsd:long',
      },
    });
  });

  it('a log line has the text of an error only through escapeLogText or stackForLog', () => {
    expectOnly(unescapedErrorsInLogs(source), {
      known: {
        '#88': [
          `${DB}: "PostgreSQL rollback failed…" with rollbackError.stack`,
          `${DB}: "Cannot connect with the replaced database TLS files…; keeping the curr" with error.message`,
          `${DB}: "Cannot load the replaced database TLS files; keeping the current pool…" with error.message`,
          `${DB}: "Ending a database pool failed: …" with error.message`,
          `${DB}: "Reloading the database TLS files failed: …" with error.message`,
          // The callback that watchFiles gives its warnings to.
          `${DB}: "message" with error.message`,
        ],
        [NO_ISSUE]: [
          `${TLS}: "Cannot apply the replaced TLS certificate; keeping the current one: …" with error.message`,
          `${TLS}: "Cannot load the replaced TLS certificate; still serving … (valid until" with error.message`,
          `${TLS}: "Cannot watch … (…); checking every … s" with error.message`,
          `${TLS}: "Watching … failed (…); checking every … s" with error.message`,
          'src/main.ts: "message" with error.stack',
        ],
      },
      accepted: {
        'src/common/filters/all-exceptions.filter.ts: "Unhandled exception on … …: …" with exception':
          'no HttpException reaches that line, so its message is one of the two fixed texts of resolveErrorMessage',
      },
    });
  });

  // The lists above show that a check sees what src/ has today; these samples, that it keeps seeing each
  // form of a violation when its list is empty, and leaves alone what only looks like one.
  describe('see a violation in new code', () => {
    const SAMPLES: Record<string, string> = {
      'src/domain/sample.ts': `
        import type { A } from '../infrastructure/onedb-triples/triple.types';
        export { B } from '../common/log-text';
        export type C = import('../validation/env.schema').AppConfig;
        export const d = () => import('../auth/public.decorator');
        import { e } from '@nestjs/common';
        import { f } from './rdf/rdf-language-tag';
        // import { g } from '../api/health/health.module';`,
      'src/infrastructure/db/sample.ts': `
        import { a } from '../../auth/request-context';
        import { b } from '../../api/health/health.module';
        import { c } from '../../common/log-text';`,
      'src/auth/sample.ts': `
        import { a } from '../infrastructure/db/sql-state.util';
        import { b } from '../infrastructure/tls/tls.module';`,
      'src/api/sql.sample.ts': `
        export const a = 'SELECT 1';
        export const b = (table: string) => \`
          update "\${table}" set "id" = 1\`;
        export const c = 'INSERT ' + 'INTO "Triples" VALUES ($1)';
        export const d = (where: string) => \`\${where} ORDER BY "id"\`;
        export const e = "nextval(pg_get_serial_sequence('t', 'id'))";
        export const f = 'ROLLBACK';
        // SELECT 2
        export const texts = ['Select a value from the list', 'Cannot update the set', 'delete', 'where and from'];`,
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
            return [(this.e as Partial<TripleService>).planInserts, (service as unknown as Partial<TripleService>).planInserts, (socket as Partial<TripleService>).planInserts];
          }
        }
        export class Plain { constructor(readonly limit = 1, readonly name?: string) {} }`,
      'src/api/constants.sample.ts': `
        export const a = 'http://www.w3.org/ns/shacl#';
        export const b = (name: string) => \`<http://www.w3.org/2001/XMLSchema#\${name}>\`;
        export const c = "WHERE p = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type'";
        export const d = [2_147_483_647, 0x7fff, -9223372036854775808n, 'at most 32767', 132767];
        export const e = 'SELECT pg_try_advisory_lock(184702, 2)';
        // http://www.w3.org/ns/shacl# and 32768`,
      'src/api/logs.sample.ts': `
        import { Logger } from '@nestjs/common';
        import { boundedText, escapeLogText, stackForLog } from '../common/log-text';
        const logger = new Logger('Sample');
        const text = (error: unknown): string => { if (error instanceof Error) return error.message; return 'unknown'; };
        const line = (name: string, value: string): string => name + ': ' + value;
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
        }
        export function fine(error: Error, status: number): void {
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
    const inSamples = (find: (source: Source) => string[]) => find(withSamples).filter((found) => found.includes('sample'));

    it.each<[string, (source: Source) => string[], string[]]>([
      ['layers', forbiddenImports, [
        'src/auth/sample.ts imports src/infrastructure/db/sql-state.util',
        'src/domain/sample.ts imports @nestjs/common',
        'src/domain/sample.ts imports src/auth/public.decorator',
        'src/domain/sample.ts imports src/common/log-text',
        'src/domain/sample.ts imports src/infrastructure/onedb-triples/triple.types',
        'src/domain/sample.ts imports src/validation/env.schema',
        'src/infrastructure/db/sample.ts imports src/api/health/health.module',
        'src/infrastructure/db/sample.ts imports src/auth/request-context',
      ]],
      ['optional injections', optionalInjections, ['a', 'b', 'c'].map((name) => `src/api/injection.sample.ts: Sample.${name}`)],
      ['probed collaborators', probedCollaborators, ['e as Partial', 'service as unknown as Partial', 'this.e as Partial'].map((cast) => `src/api/injection.sample.ts: ${cast}<TripleService>`)],
      ['namespaces', namespaces, ['rdf:type', 'sh:', 'xsd:'].map((name) => `src/api/constants.sample.ts: ${name}`)],
      ['integer limits', integerLimits, ['2147483647', '32767', '32767', '9223372036854775808'].map((limit) => `src/api/constants.sample.ts: ${limit}`)],
      ['advisory locks', advisoryLocks, ['184702', 'pg_try_advisory_lock'].map((name) => `src/api/constants.sample.ts: ${name}`)],
      ['error texts in logs', unescapedErrorsInLogs, [
        '"a …" with error.message', '"message" with error.message', '"c …" with error.message', '"d" with error.stack', '"e …" with unknownError', '"f …" with error',
        '"text(unknownError)" with error.message', '"later" with error.message', '"i …" with error.message', '"j …" with (unknownError as { message?: string }).message',
        '"k …" with error.message', '"l" with error', `"['m', error.message].join(' ')" with error.message`,
      ].map((found) => `src/api/logs.sample.ts: ${found}`)],
    ])('%s', (_rule, find, expected) => {
      expect(inSamples(find).sort()).toEqual([...expected].sort());
    });

    it('SQL', () => {
      expect(inSamples(sqlOutsideAdapters).filter((found) => found.includes('sql.sample'))).toEqual([
        'INSERT INTO "Triples" VALUES ($1)', 'ROLLBACK', 'SELECT 1', "nextval(pg_get_serial_sequence('t', 'id'))", 'update "…" set "id" = 1', '… ORDER BY "id"',
      ].map((found) => `src/api/sql.sample.ts: ${found}`));
    });
  });
});
