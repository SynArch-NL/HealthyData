import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { pathToFileURL } from 'node:url';

// What the documents say about the files of this repository: links and anchors resolve, the paths and npm
// scripts they name exist, and their lists of tables, settings and services are complete (#154). The test
// suite checks this (tests/documents.spec.ts). CI also runs this file with Node alone for a pull request
// that changes only documentation, which skips the tests; so it imports nothing but Node's own modules
// and has only types that Node can strip.

/** Reads a file by its path from the root of the repository; undefined when there is none. */
type Read = (path: string) => string | undefined;

/** The notes of finished work describe the repository of their day. */
const HISTORY = /^docs\/(commits\/|commit-summary-)/;
/** Folders with code or documents; an installation, a build and local files are not looked through. */
const FOLDERS = ['.github', 'docker', 'docs', 'scripts', 'sql', 'src', 'tests'];

/** Names that are no file of this repository, or not a script of it any more, with the reason. */
const ACCEPTED: Record<string, string> = {
  'AGENTS.md: path docs/adr/README.md': 'an example in the shared block, which goes on with "or its equivalent"',
  'docs/architecture/authentication-implementation-plan.md: script test:integration': 'the plan tells what its first phase removed',
};

/** The files of the repository, as paths from its root with `/`. */
function repositoryFiles(): string[] {
  const inFolders = FOLDERS.filter((folder) => existsSync(folder)).flatMap((folder) =>
    readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
      .map((entry) => posix.join(entry.parentPath.replaceAll('\\', '/'), entry.name)));
  return [...readdirSync('.', { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name), ...inFolders];
}

const withoutCode = (text: string): string => text.replace(/^( *)```[\s\S]*?^ *```/gm, '');

/** The anchors GitHub gives the headings of a document. */
function anchors(text: string): Set<string> {
  const seen = new Map<string, number>();
  const result = new Set<string>();
  for (const [, heading] of withoutCode(text).matchAll(/^#{1,6} +(.*?)[ #]*$/gm)) {
    const anchor = heading!.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').toLowerCase().replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, '').replaceAll(' ', '-');
    const count = seen.get(anchor) ?? 0;
    seen.set(anchor, count + 1);
    result.add(count ? `${anchor}-${count}` : anchor);
  }
  return result;
}

function brokenLinks(document: string, text: string, read: Read, files: Set<string>): string[] {
  const prose = withoutCode(text).replace(/`[^`\n]*`/g, '');
  const targets = [...prose.matchAll(/\]\((?:<([^>]+)>|([^)\s]+))(?: "[^"]*")?\)/g), ...prose.matchAll(/^\[[^\]]+\]: +(?:<([^>]+)>|(\S+))/gm)];
  return targets.map((match) => match[1] ?? match[2]!).filter((target) => !/^[a-z][a-z+.-]*:/i.test(target)).flatMap((target) => {
    const [path, anchor] = decodeURIComponent(target).split('#') as [string, string?];
    const file = path ? posix.normalize(posix.join(posix.dirname(document), path)).replace(/\/$/, '') : document;
    if (!files.has(file) && ![...files].some((name) => name.startsWith(`${file}/`))) return [`link ${target}`];
    return anchor && file.endsWith('.md') && !anchors(read(file) ?? '').has(anchor) ? [`anchor ${target}`] : [];
  });
}

/** Paths and file names in backticks that are no file or folder here; a name without a folder may be anywhere. */
function missingPaths(text: string, files: Set<string>): string[] {
  const names = new Set([...files].map((file) => posix.basename(file)));
  return [...withoutCode(text).matchAll(/`([^`\n]+)`/g)].map((match) => match[1]!.replace(/^\.\//, '').replace(/:\d+$/, '')).filter((name) => {
    if (/[<>*{}$…]|YYYY/.test(name)) return false;
    if (FOLDERS.some((folder) => name.startsWith(`${folder}/`))) return !files.has(name) && ![...files].some((file) => file.startsWith(`${name.replace(/\/$/, '')}/`));
    return /^[\w.-]+\.(ts|mts|md|sql|sh|yml)$/.test(name) && !names.has(name);
  }).map((name) => `path ${name}`);
}

/** The text of a section: from its heading to the next one of the same or a higher level. */
function section(text: string, heading: string): string {
  const start = text.indexOf(`\n${heading}\n`);
  if (start < 0) return '';
  const rest = text.slice(start + heading.length + 2);
  const end = rest.search(new RegExp(`^#{1,${heading.indexOf(' ')}} `, 'm'));
  return end < 0 ? rest : rest.slice(0, end);
}
const named = (text: string): Set<string> => new Set([...text.matchAll(/`([^`\n]+)`/g)].map((match) => match[1]!));
const all = (text: string, pattern: RegExp): string[] => [...text.matchAll(pattern)].map((match) => match[1]!);

/** The tables of the schema file, in its order. */
export function schemaTables(read: Read = readFile): string[] {
  return all(read('sql/OneDB Postgres.sql') ?? '', /^CREATE TABLE IF NOT EXISTS "(\w+)"/gm);
}
/** The settings of HD that `.env.example` and the README describe. */
export function settings(read: Read = readFile): string[] {
  return all(read('src/validation/env.schema.ts') ?? '', /^ {4}([A-Z][A-Z0-9_]*): /gm);
}
function services(read: Read): string[] {
  return all((read('docker-compose.yml') ?? '').match(/^services:\n([\s\S]*?)^\S/m)?.[1] ?? '', /^ {2}([\w-]+):/gm);
}

/** The lists that a document keeps of things that the code or the configuration defines. */
function incompleteLists(read: Read): string[] {
  const readme = read('README.md') ?? '', boundaries = read('docs/architecture/core-api-boundaries.md') ?? '', pki = read('docs/operations/pki.md') ?? '';
  const lists: [string, string[], string][] = [
    ['README.md: "OneDB schema" lacks the table', schemaTables(read), section(readme, '## OneDB schema')],
    ['docs/architecture/core-api-boundaries.md: "OneDB schema objects in use" lacks the table', schemaTables(read), section(boundaries, '## OneDB schema objects in use')],
    ['README.md: "Local Docker workflow" lacks the service', services(read), section(readme, '## Local Docker workflow')],
    ['docs/operations/pki.md: "Compose stacks: as if on separate hosts" lacks the service', services(read), section(pki, '## Compose stacks: as if on separate hosts')],
  ];
  const example = read('.env.example') ?? '';
  return [
    ...lists.flatMap(([where, defined, text]) => defined.length ? defined.filter((name) => !named(text).has(name)).map((name) => `${where} ${name}`) : [`${where}: nothing found that defines the list`]),
    ...settings(read).filter((name) => !new RegExp(`^#? ?${name}=`, 'm').test(example)).map((name) => `.env.example lacks the setting ${name}`),
    ...settings(read).filter((name) => !new RegExp(`(?<![A-Z_])${name}(?![A-Z_])`).test(readme)).map((name) => `README.md lacks the setting ${name}`),
  ];
}

const readFile: Read = (path) => (existsSync(path) ? readFileSync(path, 'utf8').replaceAll('\r\n', '\n') : undefined);

/** One line per problem. `changed` gives files another text, for the tests of this check. */
export function documentProblems(changed: Record<string, string> = {}): string[] {
  const read: Read = (path) => changed[path] ?? readFile(path);
  const files = new Set([...repositoryFiles(), ...Object.keys(changed)]);
  const scripts = new Set(Object.keys((JSON.parse(read('package.json')!) as { scripts: object }).scripts));
  const problems = [...files].filter((file) => !HISTORY.test(file)).sort().flatMap((file) => {
    const isDocument = file.endsWith('.md');
    if (!isDocument && !/^(\.github\/.*\.yml|docker\/.*|docker-compose\.yml|Dockerfile)$/.test(file)) return [];
    const text = read(file)!;
    return [
      ...(isDocument ? brokenLinks(file, text, read, files) : []),
      ...(/^(AGENTS|README|CONTRIBUTING)\.md$/.test(file) ? missingPaths(text, files) : []),
      ...all(text, /npm run ([a-z][\w:-]*)/g).filter((name) => !scripts.has(name)).map((name) => `script ${name}`),
    ].map((problem) => `${file}: ${problem}`);
  });
  const found = new Set([...problems, ...incompleteLists(read)]);
  return [...[...found].filter((problem) => !(problem in ACCEPTED)), ...Object.keys(ACCEPTED).filter((problem) => !found.has(problem)).map((problem) => `accepted but gone: ${problem}`)];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const problems = documentProblems();
  for (const problem of problems) console.error(problem);
  if (problems.length) process.exitCode = 1;
  else console.log('The documents agree with the repository.');
}
