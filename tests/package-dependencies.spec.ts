import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

// Bare module specifiers after `from`, `import(`, `require(` and `require.resolve(`, and in a
// side-effect import.
const specifier =
  /(?:\bfrom\s+|\bimport\s*\(\s*|\brequire(?:\.resolve)?\s*\(\s*|^\s*import\s+)['"]([^'"./][^'"]*)['"]/gm;
const manifest = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as {
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  engines: { node: string };
};
// Production dependencies that HD's code does not import, and why (AGENTS.md, "Conventions").
const dependenciesWithoutImport = [
  '@fastify/static', // @nestjs/swagger has it loaded to serve the Swagger UI's assets
  'lodash', // pins the version shacl-engine resolves
  'rdf-validation', // pins the version shacl-engine resolves: 0.1.3 checks large values without a stack overflow (#89)
];

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? sourceFiles(path) : /\.[cm]?[jt]s$/.test(entry.name) ? [path] : [];
  });
}

/** The packages imported under the given directories, each with the files that import it. */
function importedPackages(...directories: string[]): Map<string, string[]> {
  const packages = new Map<string, string[]>();
  for (const file of directories.flatMap((directory) =>
    sourceFiles(join(process.cwd(), directory)),
  )) {
    for (const [, module] of readFileSync(file, 'utf8').matchAll(specifier)) {
      if (module!.startsWith('node:') || builtinModules.includes(module!)) continue;
      const name = module!.startsWith('@')
        ? module!.split('/').slice(0, 2).join('/')
        : module!.split('/')[0]!;
      packages.set(name, [...(packages.get(name) ?? []), relative(process.cwd(), file)]);
    }
  }
  return packages;
}

describe('Declared dependencies', () => {
  it('declares every package that src/ imports as a production dependency', () => {
    const undeclared = [...importedPackages('src')].filter(
      ([name]) => !(name in manifest.dependencies),
    );
    expect(undeclared).toEqual([]);
  });

  it('declares every package that scripts/ and tests/ import', () => {
    // The scripts are development tools, run through tsx (itself a development dependency) or, for
    // check:build, from the build in a tree with the development dependencies, so declared is enough.
    const declared = { ...manifest.dependencies, ...manifest.devDependencies };
    const undeclared = [...importedPackages('scripts', 'tests')].filter(
      ([name]) => !(name in declared),
    );
    expect(undeclared).toEqual([]);
  });

  it('declares no production dependency that src/ does not import, except the known ones', () => {
    const imported = importedPackages('src');
    expect(Object.keys(manifest.dependencies).filter((name) => !imported.has(name))).toEqual(
      dependenciesWithoutImport,
    );
  });

  it('names the Node version that the image and the workflow use', () => {
    const major = /^\^(\d+)\./.exec(manifest.engines.node)?.[1];
    const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');
    const image = [...read('Dockerfile').matchAll(/^FROM node:(\d+)/gm)].map((match) => match[1]);
    const workflow = [...read('.github/workflows/ci.yml').matchAll(/node-version: (\S+)/g)].map(
      (match) => match[1],
    );
    expect(image.length).toBeGreaterThan(0);
    expect(workflow.length).toBeGreaterThan(0);
    expect(new Set([...image, ...workflow])).toEqual(new Set([major]));
  });

  it('sees the imports of the SHACL engine in the validation worker', () => {
    const files = importedPackages('src');
    for (const name of [
      'shacl-engine',
      'grapoi',
      '@rdfjs/data-model',
      '@rdfjs/dataset',
      '@rdfjs/to-ntriples',
    ]) {
      expect(files.get(name)).toContain(join('src', 'validation', 'shacl', 'worker', 'engine.ts'));
    }
    expect(files.get('ret')).toContain(join('src', 'validation', 'shacl', 'worker', 'shapes.ts'));
  });

  it.each(['grapoi', 'lodash', 'rdf-validation'])(
    'lets shacl-engine resolve the root copy of %s',
    (name) => {
      // A nested copy would mean the pinned version is not the one the engine uses.
      expect(
        existsSync(join(process.cwd(), 'node_modules', 'shacl-engine', 'node_modules', name)),
      ).toBe(false);
      expect(existsSync(join(process.cwd(), 'node_modules', name))).toBe(true);
    },
  );
});
