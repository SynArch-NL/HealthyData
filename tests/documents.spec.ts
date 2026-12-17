import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { documentProblems, schemaTables, settings } from '../scripts/check-documents.mjs';

// The documents agree with the repository (#154). CI runs the same check without the tests for a pull
// request that changes only documentation (scripts/check-documents.mts).
describe('The documents', () => {
  it('have links, paths, scripts and lists that agree with the repository', () => {
    expect(documentProblems()).toEqual([]);
  });

  it('are compared with lists that are found', () => {
    expect(schemaTables()).toEqual(expect.arrayContaining(['dataTypes', 'valueList', 'Triples', 'dtShort', 'dtLangString', 'languageTags']));
    expect(settings()).toEqual(expect.arrayContaining(['NODE_ENV', 'DB_HOST', 'AUTH_CLIENTS', 'SHACL_MAX_DATA_TRIPLES', 'TLS_MODE']));
  });

  // Each sample replaces one file, or adds it, and gives exactly the problems named.
  const PAGE = 'docs/page.md';
  it.each<[string, string, string, string[]]>([
    ['a link to a file that does not exist', PAGE, '[x](architecture/none.md) [y](../README.md)', ['link architecture/none.md']],
    ['a reference to a file that does not exist', PAGE, 'See [x].\n\n[x]: none.md', ['link none.md']],
    ['a link with a space', PAGE, '[x](<../sql/OneDB Postgres.sql>) [y](../sql/OneDB%20Postgres.sql) [z](<../sql/OneDB None.sql>)', ['link ../sql/OneDB None.sql']],
    ['a link to an anchor that does not exist', PAGE, '# One `two`: three\n\n## A\n\n## A\n\n[x](#one-two-three) [y](#a-1) [z](#a-2) [r](../README.md#none)', ['anchor #a-2', 'anchor ../README.md#none']],
    ['a script that does not exist', PAGE, '`npm run build`, `npm run none`', ['script none']],
    ['a script that does not exist, in the workflow', '.github/workflows/other.yml', '      - run: npm run none', ['script none']],
  ])('%s is a problem', (_name, file, text, problems) => {
    expect(documentProblems({ [file]: text })).toEqual(problems.map((problem) => `${file}: ${problem}`));
  });

  it('what a code block or code in a line shows is no link', () => {
    expect(documentProblems({ [PAGE]: '```md\n[x](none.md)\n# Heading\n```\n\n`[x](none.md)` and [y](https://generic.test/none.md)' })).toEqual([]);
  });

  it.each<[string, string[]]>([
    ['`src/main.ts`, `src/main.ts:12`, `src/auth`, `core-dataset.ts`, `docs/commits/YYYY-MM-DD-<topic>.md`, `*.spec.ts`, `.env`', []],
    ['`src/none.ts`', ['path src/none.ts']],
    ['`none.repository.ts`', ['path none.repository.ts']],
    ['`docs/none/`', ['path docs/none/']],
  ])('CONTRIBUTING.md with %s', (text, problems) => {
    expect(documentProblems({ 'CONTRIBUTING.md': text })).toEqual(problems.map((problem) => `CONTRIBUTING.md: ${problem}`));
  });

  it('a new table, setting or service is missing from each list', () => {
    const after = (path: string, line: string, added: string) => ({ [path]: readFileSync(path, 'utf8').replace(line, line + added) });
    expect(documentProblems({
      ...after('sql/OneDB Postgres.sql', 'BEGIN;\n', 'CREATE TABLE IF NOT EXISTS "dtNew" (\n'),
      ...after('src/validation/env.schema.ts', '  .object({\n', '    NEW_SETTING: z.string(),\n'),
      ...after('docker-compose.yml', '\nservices:\n', '  new-service:\n'),
    })).toEqual([
      'README.md: "OneDB schema" lacks the table dtNew',
      'docs/architecture/core-api-boundaries.md: "OneDB schema objects in use" lacks the table dtNew',
      'README.md: "Local Docker workflow" lacks the service new-service',
      'docs/operations/pki.md: "Compose stacks: as if on separate hosts" lacks the service new-service',
      '.env.example lacks the setting NEW_SETTING',
      'README.md lacks the setting NEW_SETTING',
    ]);
  });

  it('a list is not taken as complete when its heading or its source is gone', () => {
    const problems = documentProblems({ 'docs/architecture/core-api-boundaries.md': '# Core API Boundaries', 'docker-compose.yml': 'name: hd' });
    expect(problems).toContain('docs/architecture/core-api-boundaries.md: "OneDB schema objects in use" lacks the table Triples');
    expect(problems).toContain('README.md: "Local Docker workflow" lacks the service: nothing found that defines the list');
  });
});
