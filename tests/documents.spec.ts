import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import {
  documentProblems,
  literalDatatypes,
  schemaTables,
  settings,
  valueTables,
} from '../scripts/check-documents.mjs';
import {
  IRI_TERMS,
  LANG_STRING_LITERALS,
  LITERAL_DATATYPES,
} from '../src/domain/datatypes/literal-datatypes';
import { SUPPORTED_RDF_LITERAL_DATATYPES } from '../src/domain/rdf/rdf-datatype-registry';
import { ONE_DB_VALUE_MAPPINGS } from '../src/infrastructure/onedb-values/one-db-value.mapping';
import {
  LITERAL_TABLES,
  TERM_KIND_TABLES,
} from '../src/infrastructure/onedb-values/one-db-value.tables';

// The documents agree with the repository (#154). CI runs the same check without the tests for a pull
// request that changes only documentation (scripts/check-documents.mts).
describe('The documents', () => {
  it('have links, paths, scripts and lists that agree with the repository', () => {
    expect(documentProblems()).toEqual([]);
  });

  it('are compared with lists that are found', () => {
    expect(schemaTables()).toEqual(
      expect.arrayContaining([
        'dataTypes',
        'valueList',
        'Triples',
        'dtShort',
        'dtLangString',
        'languageTags',
      ]),
    );
    expect(settings()).toEqual(
      expect.arrayContaining([
        'NODE_ENV',
        'DB_HOST',
        'AUTH_CLIENTS',
        'SHACL_MAX_DATA_TRIPLES',
        'TLS_MODE',
      ]),
    );
  });

  // The check reads the registry and the storage mapping from their source (#140): it finds what the
  // modules hold.
  it('reads the typed value tables and the names of their values as the modules hold them', () => {
    const names = (table: string) => [
      ...LITERAL_DATATYPES.filter(
        (row) => LITERAL_TABLES[row.prefixed].tableName === table,
      ).flatMap((row) => [...row.legacyNames, row.prefixed]),
      ...(table === TERM_KIND_TABLES.iri.tableName ? IRI_TERMS.legacyNames : []),
      ...(table === TERM_KIND_TABLES.langString.tableName ? [LANG_STRING_LITERALS.prefixed] : []),
    ];
    expect(valueTables()).toEqual(
      ONE_DB_VALUE_MAPPINGS.map((mapping) => ({
        table: mapping.tableName,
        id: String(mapping.dataTypeId),
        names: names(mapping.tableName),
      })),
    );
    expect(literalDatatypes()).toEqual(SUPPORTED_RDF_LITERAL_DATATYPES);
  });

  // Each sample replaces one file, or adds it, and gives exactly the problems named, next to those of today.
  const today = new Set(documentProblems());
  const problemsWith = (changed: Record<string, string>) =>
    documentProblems(changed).filter((problem) => !today.has(problem));
  const PAGE = 'docs/page.md';
  it.each<[string, string, string, string[]]>([
    [
      'a link to a file that does not exist',
      PAGE,
      '[x](architecture/none.md) [y](../README.md) [z](/none.md)',
      ['link architecture/none.md', 'link /none.md'],
    ],
    [
      'a link with a title',
      PAGE,
      '[x](none1.md "title") [x](none2.md \'title\') [x](none3.md (title))',
      ['link none1.md', 'link none2.md', 'link none3.md'],
    ],
    ['a link after code in two lines', PAGE, 'a `b\nc` [x](none.md) `d`', ['link none.md']],
    [
      'a reference to a file that does not exist',
      PAGE,
      'See [x].\n\n[x]: none.md',
      ['link none.md'],
    ],
    [
      'a link with a space',
      PAGE,
      '[x](<../sql/OneDB Postgres.sql>) [y](../sql/OneDB%20Postgres.sql) [z](<../sql/OneDB None.sql>)',
      ['link ../sql/OneDB None.sql'],
    ],
    ['a link with a bare %', PAGE, '[x](100%.md) [y](50%ab.md)', ['link 100%.md', 'link 50%ab.md']],
    [
      'a link to an anchor that does not exist',
      PAGE,
      '# One `two`: three\n\n## A\n\n## A\n\n[x](#one-two-three) [y](#a-1) [z](#a-2) [r](../README.md#none)',
      ['anchor #a-2', 'anchor ../README.md#none'],
    ],
    [
      'a script that does not exist',
      PAGE,
      '`npm run build`, `npm run none`, `npm run -s none2`',
      ['script none', 'script none2'],
    ],
    [
      'a script that does not exist, in the workflow',
      '.github/workflows/other.yml',
      '      - run: npm run none',
      ['script none'],
    ],
    [
      'a script that does not exist, in the Dockerfile',
      'Dockerfile',
      'CMD ["npm", "run", "none"]',
      ['script none'],
    ],
  ])('%s is a problem', (_name, file, text, problems) => {
    expect(problemsWith({ [file]: text })).toEqual(
      problems.map((problem) => `${file}: ${problem}`),
    );
  });

  it.each<[string, string]>([
    [
      'what a code block or code in a line shows',
      '```md\n[x](none.md)\n# Heading\n```\n\n~~~\n[x](none.md)\n~~~\n\n`[x](none.md)` and [y](https://generic.test/none.md)',
    ],
    ['a link from the root, and to the root', '[x](/README.md) [y](..)'],
    ['an anchor that the document sets itself', '<a id="here"></a>\n\n[x](#here)'],
    ['a footnote', 'Text[^1].\n\n[^1]: See the text.'],
    ['a script that a sentence goes on about', 'npm run dev: it starts.'],
  ])('%s is no problem', (_name, text) => {
    expect(problemsWith({ [PAGE]: text })).toEqual([]);
  });

  it.each<[string, string[]]>([
    [
      '`src/main.ts`, `src/main.ts:12`, `src/main.ts:1-5`, `docs/api/api-layer.md#limits`, `src/auth`, `./src/auth`, `core-dataset.ts`, `OneDB Postgres.sql`',
      [],
    ],
    [
      '`docs/commits/YYYY-MM-DD-<topic>.md`, `*.spec.ts`, `.env`, `npx vitest run tests/documents.spec.ts -t "name"`, `psql < "sql/OneDB Postgres.sql"`',
      [],
    ],
    [
      '```bash\nnode src/main.ts; psql < "sql/OneDB Postgres.sql"\nnode scripts/none.ts\n```',
      ['path scripts/none.ts'],
    ],
    ['one backtick too few in a row:\n\n| a | b` |\n| `src/none.ts` | c |', ['path src/none.ts']],
    ['one backtick too few in an item:\n\n- a b`\n- `src/none.ts`', ['path src/none.ts']],
    ['one backtick too few in a paragraph: a b`\n\n`src/none.ts`', ['path src/none.ts']],
    ['`src/none.ts`', ['path src/none.ts']],
    ['`none.repository.ts`', ['path none.repository.ts']],
    ['`OneDB None.sql`', ['path OneDB None.sql']],
    ['`none.json`, `none.yaml`', ['path none.json', 'path none.yaml']],
    ['`docs/none/`', ['path docs/none/']],
    ['`lexical/uri.ts`, `lexical/none.ts`', ['path lexical/none.ts']],
    ['`npx vitest run tests/none.spec.ts`', ['path npx vitest run tests/none.spec.ts']],
  ])('CONTRIBUTING.md with %s', (text, problems) => {
    expect(problemsWith({ 'CONTRIBUTING.md': text })).toEqual(
      problems.map((problem) => `CONTRIBUTING.md: ${problem}`),
    );
  });

  // The file as it is, with one text replaced; a checkout on Windows has other line endings.
  const edited = (path: string, from: string, to: string) => {
    const text = readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
    expect(text.split(from)).toHaveLength(2);
    return { [path]: text.replace(from, () => to).replaceAll('\n', '\r\n') };
  };
  const SCHEMA = 'sql/OneDB Postgres.sql',
    SETTINGS = 'src/config/env.schema.ts',
    COMPOSE = 'docker-compose.yml';

  it('a new table, setting or service is missing from each list', () => {
    expect(
      problemsWith({
        ...edited(
          SCHEMA,
          'BEGIN;\n',
          'BEGIN;\nCREATE TABLE IF NOT EXISTS "dtNew" (\nCREATE TABLE public."dtOther" (\n',
        ),
        ...edited(
          SETTINGS,
          '  .object({\n',
          '  .object({\n    NEW_SETTING: z.string(),\n    OTHER_SETTING:\n      z.string(),\n',
        ),
        ...edited(
          COMPOSE,
          '\nservices:\n',
          '\nservices:\n  new-service:\n# A comment\n  other-service:\n',
        ),
      }),
    ).toEqual([
      'docs/architecture/core-api-boundaries.md: "OneDB schema objects in use" lacks the table dtNew',
      'docs/architecture/core-api-boundaries.md: "OneDB schema objects in use" lacks the table dtOther',
      'README.md: "Local Docker workflow" lacks the service new-service',
      'README.md: "Local Docker workflow" lacks the service other-service',
      'docs/operations/pki.md: "Compose stacks: as if on separate hosts" lacks the service new-service',
      'docs/operations/pki.md: "Compose stacks: as if on separate hosts" lacks the service other-service',
      'docker-compose.yml: its header lacks the service new-service',
      'docker-compose.yml: its header lacks the service other-service',
      '.env.example lacks the setting NEW_SETTING',
      '.env.example lacks the setting OTHER_SETTING',
      'README.md lacks the setting NEW_SETTING',
      'README.md lacks the setting OTHER_SETTING',
    ]);
  });

  it('a table, setting or service that is gone is still in the lists', () => {
    expect(
      problemsWith({
        ...edited(SCHEMA, 'CREATE TABLE IF NOT EXISTS "dtTime" (', '('),
        ...edited(SETTINGS, '\n    LOG_LEVEL:', '\n    // '),
        ...edited(COMPOSE, '\n  client-cert:\n', '\n  # gone\n'),
      }),
    ).toEqual([
      'docs/architecture/core-api-boundaries.md: "OneDB schema objects in use" has dtTime, which is no table',
      'README.md: "Local Docker workflow" has client-cert, which is no service',
      'docker-compose.yml: its header has client-cert, which is no service',
      '.env.example has LOG_LEVEL, which nothing reads',
    ]);
  });

  it('the paths that the documents of the contract name exist', () => {
    expect(
      problemsWith({
        ...edited(
          'docs/api/api-layer.md',
          'scripts/measure-shape-in-values.ts',
          'scripts/measure-shape-in-none.ts',
        ),
        ...edited(
          'docs/architecture/core-api-boundaries.md',
          'src/validation/shacl/core-dataset.ts',
          'src/validation/shacl/none.ts',
        ),
      }),
    ).toEqual([
      'docs/api/api-layer.md: path npx tsx scripts/measure-shape-in-none.ts',
      'docs/architecture/core-api-boundaries.md: path src/validation/shacl/none.ts',
    ]);
  });

  it('the header of the Compose file names every service', () => {
    expect(problemsWith(edited(COMPOSE, '#   ca-fingerprint ', '#   ca-none        '))).toEqual([
      'docker-compose.yml: its header lacks the service ca-fingerprint',
      'docker-compose.yml: its header has ca-none, which is no service',
    ]);
  });

  it('a name elsewhere in the section does not put it in the list', () => {
    expect(
      problemsWith(edited('README.md', '   - `postgres`: ', '   - PostgreSQL (`postgres`): ')),
    ).toEqual(['README.md: "Local Docker workflow" lacks the service postgres']);
    const where =
      'docs/operations/pki.md: "Compose stacks: as if on separate hosts" lacks the service';
    expect(
      problemsWith(
        edited('docs/operations/pki.md', '`schema` + `schema-cert`, the migration step; ', ''),
      ),
    ).toEqual([`${where} schema`, `${where} schema-cert`]);
  });

  const API_LAYER = 'docs/api/api-layer.md';

  it("the API layer's table of the typed values follows the registry and the storage mapping", () => {
    const where = `${API_LAYER}: "Datatypes and their tables"`;
    // A datatype added by a row and its storage entry, as tests/fictitious-datatype.spec.ts adds one.
    expect(
      problemsWith({
        ...edited(
          'src/domain/datatypes/literal-datatypes.ts',
          "  xsd('hexBinary', {\n",
          "  xsd('gYear', {\n    legacyNames: ['gYear'],\n  }),\n  xsd('hexBinary', {\n",
        ),
        ...edited(
          'src/infrastructure/onedb-values/one-db-value.tables.ts',
          "  'xsd:hexBinary': ",
          "  'xsd:gYear': table(17, 'dtGYear', 'integer'),\n  'xsd:hexBinary': ",
        ),
      }),
    ).toEqual([
      `${where} lacks the table dtGYear`,
      `${API_LAYER}: "Supported RDF literal datatypes" lacks xsd:gYear`,
    ]);
    expect(
      problemsWith(
        edited(
          API_LAYER,
          '| `decimal`, `numeric`, `xsd:decimal` | `4` |',
          '| `decimal`, `xsd:decimal`, `xsd:gYear` | `5` |',
        ),
      ),
    ).toEqual([
      `${where} gives dtDecimal the id 5, not 4`,
      `${where} lacks numeric in dtDecimal`,
      `${where} has xsd:gYear in dtDecimal, which it does not hold`,
    ]);
    expect(
      problemsWith(
        edited(API_LAYER, '| `time` / `xsd:time` | `9` | `dtTime` |\n', '| `x` | `17` | `dtX` |\n'),
      ),
    ).toEqual([`${where} lacks the table dtTime`, `${where} has dtX, which is no table`]);
    // Every row of a table counts, not the first one only.
    expect(
      problemsWith(
        edited(
          API_LAYER,
          '| `int` / `xsd:int` | `2` | `dtInt` |\n',
          '| `int` / `xsd:int` | `2` | `dtInt` |\n| `int` | `7` | `dtInt` |\n',
        ),
      ),
    ).toEqual([`${where} gives dtInt the id 7, not 2`]);
  });

  it("the API layer's list of the literal datatypes is the registry's, in its order", () => {
    const where = `${API_LAYER}: "Supported RDF literal datatypes"`;
    const order = `${where} is not in the order of the registry: ${SUPPORTED_RDF_LITERAL_DATATYPES.join(', ')}`;
    expect(problemsWith(edited(API_LAYER, '- `xsd:float`\n', ''))).toEqual([
      `${where} lacks xsd:float`,
    ]);
    expect(
      problemsWith(edited(API_LAYER, '- `xsd:float`\n', '- `xsd:float`\n- `xsd:gYear`\n')),
    ).toEqual([`${where} has xsd:gYear, which the API does not take`]);
    expect(
      problemsWith(
        edited(API_LAYER, '- `xsd:double`\n- `xsd:float`\n', '- `xsd:float`\n- `xsd:double`\n'),
      ),
    ).toEqual([order]);
    expect(
      problemsWith(edited(API_LAYER, '- `xsd:float`\n', '- `xsd:float`\n- `xsd:float`\n')),
    ).toEqual([order]);
    // A row added to the registry, as tests/fictitious-datatype.spec.ts adds one.
    expect(
      problemsWith(
        edited(
          'src/domain/datatypes/literal-datatypes.ts',
          "  xsd('hexBinary', {\n",
          "  xsd('gYear', {\n    legacyNames: [],\n  }),\n  xsd('hexBinary', {\n",
        ),
      ),
    ).toEqual([`${where} lacks xsd:gYear`]);
  });

  it('a list may say more about a name', () => {
    expect(
      problemsWith(
        edited(
          'docs/architecture/core-api-boundaries.md',
          'OneDB tables:\n\n- `dataTypes`\n',
          'OneDB tables:\n\n- `dataTypes`, which `onedb_api` only reads\n',
        ),
      ),
    ).toEqual([]);
  });

  it('a list is not taken as right when its heading or its source is gone', () => {
    const problems = problemsWith({
      'docs/architecture/core-api-boundaries.md': '# Core API Boundaries',
      [COMPOSE]: 'name: hd',
    });
    expect(problems).toContain(
      'docs/architecture/core-api-boundaries.md: "OneDB schema objects in use" lacks the table Triples',
    );
    expect(problems).toContain(
      'README.md: "Local Docker workflow": nothing found that defines its services',
    );
  });
});
