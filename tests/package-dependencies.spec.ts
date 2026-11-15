import { readdirSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

// Bare module specifiers after `from`, `import(` and `require(`, and in a side-effect import, also
// inside the source of the SHACL worker, which is a string.
const specifier = /(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)['"]([^'"./][^'"]*)['"]/gm;
const manifest = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as {
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
};

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? sourceFiles(path) : /\.[cm]?[jt]s$/.test(entry.name) ? [path] : [];
  });
}

/** The packages imported under the given directories, each with the files that import it. */
function importedPackages(...directories: string[]): Map<string, string[]> {
  const packages = new Map<string, string[]>();
  for (const file of directories.flatMap((directory) => sourceFiles(join(process.cwd(), directory)))) {
    for (const [, module] of readFileSync(file, 'utf8').matchAll(specifier)) {
      if (module!.startsWith('node:') || builtinModules.includes(module!)) continue;
      const name = module!.startsWith('@') ? module!.split('/').slice(0, 2).join('/') : module!.split('/')[0]!;
      packages.set(name, [...(packages.get(name) ?? []), relative(process.cwd(), file)]);
    }
  }
  return packages;
}

describe('Declared dependencies', () => {
  it('declares every package that src/ and scripts/ import as a production dependency', () => {
    const undeclared = [...importedPackages('src', 'scripts')].filter(([name]) => !(name in manifest.dependencies));
    expect(undeclared).toEqual([]);
  });

  it('declares every package that tests/ import', () => {
    const declared = { ...manifest.dependencies, ...manifest.devDependencies };
    const undeclared = [...importedPackages('tests')].filter(([name]) => !(name in declared));
    expect(undeclared).toEqual([]);
  });

  it('sees the dynamic imports of the SHACL worker source', () => {
    const files = importedPackages('src');
    for (const name of ['shacl-engine', 'grapoi', '@rdfjs/data-model', '@rdfjs/dataset']) {
      expect(files.get(name)).toContain(join('src', 'validation', 'shacl', 'core-worker-source.ts'));
    }
  });
});
