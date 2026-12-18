import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// The program of the validation worker is JavaScript in a template of the file below (#141 makes it
// code of its own), where the formatter does not see it. This puts that program in the form of the
// formatter: each substitution becomes a name of the same length, Biome formats the program as a
// JavaScript file, and the substitutions come back. `npm run format` runs it; with --check, which
// `npm run check:format` passes, it only fails when the program is not in that form. The width of
// its comments, which Biome does not wrap, is checked with that of src/ (tests/source-rules.spec.ts).
// Node runs this file as it is, so it has only types that Node can strip.

const FILE = 'src/validation/shacl/core-worker-source.ts';
const START = 'export const coreWorkerSource = String.raw`';
const END = '`;';

const text = readFileSync(FILE, 'utf8');
const start = text.indexOf(START) + START.length;
const end = text.lastIndexOf(END);
if (start < START.length || end < start)
  throw new Error(`${FILE}: the template of the worker is gone`);

/**
 * Where the substitution that starts at `at` ends, past its closing brace. It skips strings, but it
 * does not follow a regular expression, a comment or a template in a substitution.
 */
function endOfSubstitution(template: string, at: number): number {
  let depth = 0;
  for (let index = at + 1; index < template.length; index += 1) {
    const character = template[index];
    if (character === '\n') break;
    if (character === "'" || character === '"' || character === '`') {
      // A string ends at the next quote of its kind that no backslash escapes.
      for (
        index += 1;
        index < template.length && template[index] !== character && template[index] !== '\n';
        index += 1
      )
        if (template[index] === '\\') index += 1;
    } else if (character === '{') depth += 1;
    else if (character === '}' && --depth === 0) return index + 1;
  }
  throw new Error(
    `${FILE}: the substitution that starts with ${template.slice(at).split('\n')[0]} does not end on its line, or holds a regular expression, a comment or a template that this script does not follow`,
  );
}

/** The substitutions of the template, in order, and the program with a name in place of each. */
function withNames(template: string): { program: string; substitutions: string[] } {
  const substitutions: string[] = [];
  let program = '';
  let from = 0;
  for (let at = template.indexOf('${'); at >= 0; at = template.indexOf('${', from)) {
    const close = endOfSubstitution(template, at);
    substitutions.push(template.slice(at, close));
    program += template.slice(from, at) + nameOf(substitutions, substitutions.length - 1);
    from = close;
  }
  return { program: program + template.slice(from), substitutions };
}

/**
 * A name as long as the substitution it stands for, so that the formatter measures the real line:
 * `$` and the number of the substitution, filled up with `$`. A substitution has at least four
 * characters (`${a}`), and that name at most three below the hundredth.
 */
function nameOf(substitutions: string[], index: number): string {
  return `$${index}`.padEnd(substitutions[index]!.length, '$');
}

const biome = createRequire(import.meta.url).resolve('@biomejs/biome/bin/biome');

function format(template: string): string {
  const { program, substitutions } = withNames(template);
  const result = spawnSync(process.execPath, [biome, 'format', '--stdin-file-path=worker.js'], {
    input: program,
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    process.stderr.write(
      `${FILE}: Biome cannot format the program of the worker\n${result.stderr}`,
    );
    process.exit(1);
  }
  let formatted = result.stdout;
  substitutions.forEach((substitution, index) => {
    const name = nameOf(substitutions, index);
    if (formatted.split(name).length !== 2) throw new Error(`${FILE}: ${name} is not found once`);
    formatted = formatted.replace(name, () => substitution);
  });
  if (formatted.includes('`')) throw new Error(`${FILE}: the formatted program holds a backtick`);
  return formatted.startsWith('\n') ? formatted : `\n${formatted}`;
}

const template = text.slice(start, end);
// Biome gives some call chains their final form only in a second pass, as for the other files.
const formatted = format(format(template));
if (formatted === template) process.exit();
if (process.argv.includes('--check')) {
  process.stderr.write(
    `${FILE}: the program of the worker is not in the form of the formatter; npm run format writes it\n`,
  );
  process.exit(1);
}
writeFileSync(FILE, text.slice(0, start) + formatted + text.slice(end));
console.log(`${FILE}: the program of the worker is formatted`);
