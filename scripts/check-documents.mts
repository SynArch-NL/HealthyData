import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';

// What the documents say about the files of this repository: links and anchors resolve, the paths and npm
// scripts they name exist, and their lists of tables, settings and services are right (#154). The test
// suite checks this (tests/documents.spec.ts). CI also runs this file with Node alone for a pull request
// that changes only documentation, which skips the tests; so it imports nothing but Node's own modules
// and has only types that Node can strip.

/** Reads a file by its path from the root of the repository; undefined when there is none. */
type Read = (path: string) => string | undefined;

/** The notes of finished work describe the repository of their day. */
const HISTORY = /^docs\/commits\//;
/** Folders with code or documents; an installation, a build and local files are not looked through. */
const FOLDERS = ['.github', 'docker', 'docs', 'scripts', 'sql', 'src', 'tests'];

/** Names that are no file of this repository, or not a script of it any more, with the reason. */
const ACCEPTED: Record<string, string> = {
  'AGENTS.md: path docs/adr/README.md':
    'an example in the shared block, which goes on with "or its equivalent"',
  'README.md: path ca.json': 'the configuration of the CA, in the volume of its container',
  'docs/architecture/authentication-implementation-plan.md: script test:integration':
    'the plan tells what its first phase removed',
};

/** The files of the repository, as paths from its root with `/`. */
function repositoryFiles(): string[] {
  const inFolders = FOLDERS.filter((folder) => existsSync(folder)).flatMap((folder) =>
    readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => posix.join(entry.parentPath.replaceAll('\\', '/'), entry.name)),
  );
  return [
    ...readdirSync('.', { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name),
    ...inFolders,
  ];
}

const BLOCK = /^( *)(`{3,}|~{3,})[\s\S]*?^ *\2/gm;
const withoutBlocks = (text: string): string => text.replace(BLOCK, '');
/** Code in a line of text. It may go on in the next line, but not in another paragraph, row, item or heading. */
const CODE = /(?<!`)(`+)(?!`)((?:(?!\n\s*(?:\n|[|>#]|[-*+] |\d+[.)] ))[\s\S])+?)(?<!`)\1(?!`)/g;
const codes = (text: string): string[] =>
  [...withoutBlocks(text).matchAll(CODE)].map((match) =>
    match[2]!.replace(/\s*\n\s*/g, ' ').trim(),
  );

/** The anchors GitHub gives the headings of a document, and those it sets itself. */
function anchors(text: string): Set<string> {
  const seen = new Map<string, number>();
  const prose = withoutBlocks(text);
  const result = new Set(
    [...prose.matchAll(/<a (?:id|name)="([^"]+)"/g)].map((match) => match[1]!),
  );
  for (const [, heading] of prose.matchAll(/^#{1,6} +(.*?)[ #]*$/gm)) {
    const anchor = heading!
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, '')
      .replaceAll(' ', '-');
    const count = seen.get(anchor) ?? 0;
    seen.set(anchor, count + 1);
    result.add(count ? `${anchor}-${count}` : anchor);
  }
  return result;
}

/** A link is relative to its document, or with `/` in front to the root of the repository. */
function brokenLinks(document: string, text: string, read: Read, files: Set<string>): string[] {
  const prose = withoutBlocks(text).replace(CODE, '');
  const targets = [
    ...prose.matchAll(/\]\(\s*(?:<([^>]+)>|([^)\s]+))(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g),
    ...prose.matchAll(/^\[(?!\^)[^\]]+\]: +(?:<([^>]+)>|(\S+))/gm),
  ];
  return targets
    .map((match) => match[1] ?? match[2]!)
    .filter((target) => !/^[a-z][a-z+.-]*:/i.test(target))
    .flatMap((target) => {
      const [path, anchor] = decoded(target).split('#') as [string, string?];
      const file = path
        ? posix
            .join('.', path.startsWith('/') ? path : posix.join(posix.dirname(document), path))
            .replace(/^\/|\/$/g, '')
        : document;
      if (file && file !== '.' && !files.has(file) && !isFolder(file, files))
        return [`link ${target}`];
      return anchor && file.endsWith('.md') && !anchors(read(file) ?? '').has(anchor)
        ? [`anchor ${target}`]
        : [];
    });
}
/** A target with a % that is no code is left as it is. */
function decoded(target: string): string {
  try {
    return decodeURIComponent(target);
  } catch {
    return target;
  }
}
const isFolder = (path: string, files: Set<string>): boolean =>
  [...files].some((file) => file.startsWith(`${path}/`));

/**
 * Paths and file names in code that are no file or folder here, also as a word of a command. A path that
 * does not start at the root, or a name without a folder, is the end of the path of some file.
 */
function missingPaths(text: string, files: Set<string>): string[] {
  const exists = (name: string): boolean =>
    files.has(name) ||
    isFolder(name.replace(/\/$/, ''), files) ||
    [...files].some((file) => file.endsWith(`/${name}`));
  const plain = (name: string): string =>
    name
      .replace(/[;,]$/, '')
      .replace(/^["']|["']$/g, '')
      .replace(/^\.\//, '')
      .replace(/(:\d+(-\d+)?|#[\w-]+)$/, '');
  const isPath = (name: string): boolean =>
    !/[<>*{}$…]|YYYY/.test(name) &&
    (FOLDERS.some((folder) => name.startsWith(`${folder}/`)) ||
      /^(?:[\w.-]+\/)*[\w.-]+\.(ts|mts|md|sql|sh|ya?ml|json)$/.test(name));
  // A text in quotes is one word, as in a shell.
  const missing = (code: string): string[] =>
    (code.match(/(?<!\S)(?:"[^"\n]*"|'[^'\n]*')|\S+/g) ?? [])
      .map(plain)
      .filter((word) => isPath(word) && !exists(word));
  return [
    ...codes(text).filter((code) => !exists(plain(code)) && missing(code).length > 0),
    ...[...text.matchAll(BLOCK)].flatMap(([block]) => missing(block)),
  ].map((path) => `path ${path}`);
}

/** The text of a section: from its heading to the next one of the same or a higher level. */
function section(text: string, heading: string): string {
  const start = text.indexOf(`\n${heading}\n`);
  if (start < 0) return '';
  const rest = text.slice(start + heading.length + 2);
  const end = rest.search(new RegExp(`^#{1,${heading.indexOf(' ')}} `, 'm'));
  return end < 0 ? rest : rest.slice(0, end);
}
const all = (text: string, pattern: RegExp): string[] =>
  [...text.matchAll(pattern)].map((match) => match[1]!);

/** The tables of the schema file, in its order. */
export function schemaTables(read: Read = readFile): string[] {
  return all(
    read('sql/OneDB Postgres.sql') ?? '',
    /^ *CREATE TABLE (?:IF NOT EXISTS )?(?:"?public"?\.)?"?(\w+)"?/gim,
  );
}
/** The settings of HD that `.env.example` and the README describe. */
export function settings(read: Read = readFile): string[] {
  return all(read('src/config/env.schema.ts') ?? '', /^ {4}([A-Z][A-Z0-9_]*):/gm);
}
/** A typed value table: its id in the `dataTypes` catalog, and the names that the API gives its values. */
export interface ValueTable {
  table: string;
  id: string;
  names: string[];
}
/**
 * The typed value tables of the storage mapping (`one-db-value.tables.ts`), each with the legacy and
 * prefixed names of the rows of the registry (`literal-datatypes.ts`) that it holds, and of the term kind
 * it holds: `uri` for the IRIs, `rdf:langString` for the language-tagged literals. Read from the source,
 * as this file imports nothing of `src/`; tests/documents.spec.ts compares it with the modules.
 */
export function valueTables(read: Read = readFile): ValueTable[] {
  const rows = read('src/domain/datatypes/literal-datatypes.ts') ?? '';
  const storage = read('src/infrastructure/onedb-values/one-db-value.tables.ts') ?? '';
  const legacyNames = new Map(
    [...rows.matchAll(/^ {2}xsd\('(\w+)', \{\s*legacyNames: \[([^\]]*)\]/gm)].map((match) => [
      `xsd:${match[1]}`,
      all(match[2]!, /'(\w+)'/g),
    ]),
  );
  const kinds = new Map(
    [...storage.matchAll(/^ {2}(\w+): (?:\{\s*\.{3})?table\((\d+), '(\w+)'/gm)].map((match) => [
      match[1]!,
      { id: match[2]!, table: match[3]! },
    ]),
  );
  const tables = new Map<string, ValueTable>();
  const add = (entry: { id: string; table: string } | undefined, names: string[]): void => {
    if (!entry) return;
    const known = tables.get(entry.table) ?? { ...entry, names: [] };
    tables.set(entry.table, { ...known, names: [...known.names, ...names] });
  };
  for (const kind of kinds.values()) add(kind, []);
  for (const [, prefixed, id, table, kind] of storage.matchAll(
    /^ {2}'(\w+:\w+)': (?:table\((\d+), '(\w+)'|TERM_KIND_TABLES\.(\w+))/gm,
  ))
    add(kind ? kinds.get(kind) : { id: id!, table: table! }, [
      ...(legacyNames.get(prefixed!) ?? []),
      prefixed!,
    ]);
  add(
    kinds.get('iri'),
    all(rows, /^export const IRI_TERMS = \{\s*legacyNames: \[([^\]]*)\]/gm).flatMap((names) =>
      all(names, /'(\w+)'/g),
    ),
  );
  add(
    kinds.get('langString'),
    all(rows, /^export const LANG_STRING_LITERALS = \{\s*prefixed: '([^']+)'/gm),
  );
  return [...tables.values()].sort((left, right) => Number(left.id) - Number(right.id));
}
/** The document that holds the table of the typed values and the list of the literal datatypes. */
const DATATYPES = ['docs/api/api-layer.md', '### Datatypes and their tables'] as const;

/**
 * What the API layer's table of the typed values says that `valueTables` does not, or the other way
 * round.
 */
function wrongValueTables(read: Read): string[] {
  const where = `${DATATYPES[0]}: "${DATATYPES[1].replace(/^#+ /, '')}"`;
  const defined = valueTables(read);
  if (defined.length === 0) return [`${where}: nothing found that defines its tables`];
  const name = /^\w+(:\w+)?$/;
  const listed = [
    ...section(read(DATATYPES[0]) ?? '', DATATYPES[1]).matchAll(/^\|(.*?)\| `(\d+)` \| `(\w+)`/gm),
  ].map(([, names, id, table]) => ({
    table: table!,
    id: id!,
    names: codes(names!).filter((code) => name.test(code)),
  }));
  return [
    ...defined.flatMap(({ table, id, names }) => {
      // Every row that names the table, not the first one only.
      const lines = listed.filter((entry) => entry.table === table);
      if (lines.length === 0) return [`${where} lacks the table ${table}`];
      return [
        ...lines
          .filter((line) => line.id !== id)
          .map((line) => `${where} gives ${table} the id ${line.id}, not ${id}`),
        ...names
          .filter((known) => !lines.some((line) => line.names.includes(known)))
          .map((known) => `${where} lacks ${known} in ${table}`),
      ];
    }),
    ...listed.flatMap(({ table, names }) => {
      const known = defined.find((entry) => entry.table === table);
      if (!known) return [`${where} has ${table}, which is no table`];
      return names
        .filter((listedName) => !known.names.includes(listedName))
        .map((listedName) => `${where} has ${listedName} in ${table}, which it does not hold`);
    }),
  ];
}
/**
 * The prefixed names of the literal datatypes that the API takes: the rows of the registry
 * (`literal-datatypes.ts`) in their order, then `rdf:langString`, as
 * `SUPPORTED_RDF_LITERAL_DATATYPES` lists them. Read from the source; tests/documents.spec.ts
 * compares it with the module.
 */
export function literalDatatypes(read: Read = readFile): string[] {
  const rows = read('src/domain/datatypes/literal-datatypes.ts') ?? '';
  return [
    ...all(rows, /^ {2}xsd\('(\w+)', \{/gm).map((name) => `xsd:${name}`),
    ...all(rows, /^export const LANG_STRING_LITERALS = \{\s*prefixed: '([^']+)'/gm),
  ];
}
/**
 * What the API layer's list of the literal datatypes says that `literalDatatypes` does not, or the
 * other way round, or another order.
 */
function wrongLiteralDatatypes(read: Read): string[] {
  const where = `${DATATYPES[0]}: "Supported RDF literal datatypes"`;
  const defined = literalDatatypes(read);
  if (defined.length === 0) return [`${where}: nothing found that defines its datatypes`];
  const list =
    section(read(DATATYPES[0]) ?? '', DATATYPES[1]).match(
      /^Supported RDF literal datatypes:\n\n((?:- .*\n?)*)/m,
    )?.[1] ?? '';
  const listed = all(list, /^- `([^`]+)`/gm);
  const problems = [
    ...defined.filter((name) => !listed.includes(name)).map((name) => `${where} lacks ${name}`),
    ...listed
      .filter((name) => !defined.includes(name))
      .map((name) => `${where} has ${name}, which the API does not take`),
  ];
  return problems.length > 0 || listed.join() === defined.join()
    ? problems
    : [`${where} is not in the order of the registry: ${defined.join(', ')}`];
}
function services(read: Read): string[] {
  return all(
    (read('docker-compose.yml') ?? '').match(
      /^services:\n([\s\S]*?)(?=^[^\s#]|(?![\s\S]))/m,
    )?.[1] ?? '',
    /^ {2}([\w-]+):/gm,
  );
}

/**
 * The services that the header comment of docker-compose.yml lists, a host group a line, as
 * `#   name + name   what it does`.
 */
function wrongComposeHeader(read: Read): string[] {
  const defined = services(read);
  const header = (read('docker-compose.yml') ?? '').match(/^(?:#.*\n)+/)?.[0] ?? '';
  const listed = all(header, /^# {3}([\w-]+(?: \+ [\w-]+)*) {2,}/gm).flatMap((names) =>
    names.split(' + '),
  );
  const where = 'docker-compose.yml: its header';
  return [
    ...defined
      .filter((name) => !listed.includes(name))
      .map((name) => `${where} lacks the service ${name}`),
    ...listed
      .filter((name) => !defined.includes(name))
      .map((name) => `${where} has ${name}, which is no service`),
  ];
}

/** The lists that a document keeps of things that the code or the configuration defines. */
function wrongLists(read: Read): string[] {
  // The pattern finds the names in the lines of the list; what else the section says does not count.
  const TABLES = /^- (`\w+`(?:, with the lookup table `\w+`)?)/gm;
  const lists: [file: string, heading: string, lines: RegExp, kind: string, defined: string[]][] = [
    [
      'docs/architecture/core-api-boundaries.md',
      '## OneDB schema objects in use',
      TABLES,
      'table',
      schemaTables(read),
    ],
    [
      'README.md',
      '## Local Docker workflow',
      /^ {3}- ((?:`[\w-]+`(?:, )?)+):/gm,
      'service',
      services(read),
    ],
    [
      'docs/operations/pki.md',
      '## Compose stacks: as if on separate hosts',
      /^- \*\*Host groups\.\*\* (.*)$/gm,
      'service',
      services(read),
    ],
  ];
  const example = read('.env.example') ?? '',
    readme = read('README.md') ?? '',
    compose = read('docker-compose.yml') ?? '';
  const known = settings(read);
  return [
    ...wrongValueTables(read),
    ...wrongLiteralDatatypes(read),
    ...lists.flatMap(([file, heading, lines, kind, defined]) => {
      const where = `${file}: "${heading.replace(/^#+ /, '')}"`;
      if (defined.length === 0) return [`${where}: nothing found that defines its ${kind}s`];
      const listed = all(section(read(file) ?? '', heading), lines).flatMap(codes);
      return [
        ...defined
          .filter((name) => !listed.includes(name))
          .map((name) => `${where} lacks the ${kind} ${name}`),
        // The line on the host groups also names a volume and a client, so what is gone does not show there.
        ...(file.endsWith('pki.md')
          ? []
          : listed
              .filter((name) => !defined.includes(name))
              .map((name) => `${where} has ${name}, which is no ${kind}`)),
      ];
    }),
    ...wrongComposeHeader(read),
    ...known
      .filter((name) => !new RegExp(`^#? ?${name}=`, 'm').test(example))
      .map((name) => `.env.example lacks the setting ${name}`),
    ...all(example, /^#? ?([A-Z][A-Z0-9_]*)=/gm)
      .filter(
        (name) =>
          !known.includes(name) &&
          !new RegExp(`\\$\\{${name}\\b|environment: ${name}\\b`).test(compose),
      )
      .map((name) => `.env.example has ${name}, which nothing reads`),
    ...known
      .filter((name) => !new RegExp(`(?<![A-Z_])${name}(?![A-Z_])`).test(readme))
      .map((name) => `README.md lacks the setting ${name}`),
  ];
}

const readFile: Read = (path) =>
  existsSync(path) ? readFileSync(path, 'utf8').replaceAll('\r\n', '\n') : undefined;

/** One line per problem. `changed` gives files another text, for the tests of this check. */
export function documentProblems(changed: Record<string, string> = {}): string[] {
  const read: Read = (path) => changed[path]?.replaceAll('\r\n', '\n') ?? readFile(path);
  const files = new Set([...repositoryFiles(), ...Object.keys(changed)]);
  const scripts = new Set(
    Object.keys((JSON.parse(read('package.json')!) as { scripts: object }).scripts),
  );
  const problems = [...files]
    .filter((file) => !HISTORY.test(file))
    .sort()
    .flatMap((file) => {
      const isDocument = file.endsWith('.md');
      if (
        !isDocument &&
        !/^(\.github\/.*\.yml|docker\/.*|docker-compose\.yml|Dockerfile)$/.test(file)
      )
        return [];
      const text = read(file)!;
      return [
        ...(isDocument ? brokenLinks(file, text, read, files) : []),
        ...(/^(AGENTS\.md|README\.md|CONTRIBUTING\.md|docs\/api\/api-layer\.md|docs\/architecture\/core-api-boundaries\.md)$/.test(
          file,
        )
          ? missingPaths(text, files)
          : []),
        // Also as a list of words, `["npm", "run", "dev"]`.
        ...all(text.replaceAll('", "', ' '), /npm run (?:-\S+ )*([a-z][\w-]*(?::[\w-]+)*)/g)
          .filter((name) => !scripts.has(name))
          .map((name) => `script ${name}`),
      ].map((problem) => `${file}: ${problem}`);
    });
  const found = new Set([...problems, ...wrongLists(read)]);
  return [
    ...[...found].filter((problem) => !(problem in ACCEPTED)),
    ...Object.keys(ACCEPTED)
      .filter((problem) => !found.has(problem))
      .map((problem) => `accepted but gone: ${problem}`),
  ];
}

if (/check-documents(\.mts)?$/.test(process.argv[1] ?? '')) {
  const problems = documentProblems();
  for (const problem of problems) console.error(problem);
  if (problems.length) process.exitCode = 1;
  else console.log('The documents agree with the repository.');
}
