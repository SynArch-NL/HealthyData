import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// The program of the validation worker is JavaScript in a template of the file below (#141 makes it
// code of its own), where the formatter does not see it. This puts that program in the form of the
// formatter: each substitution becomes a name of the same length, Biome formats the program as a
// JavaScript file, and the substitutions come back. A comment line of the program has to fit in the
// width, as in src/ (tests/source-rules.spec.ts), and this names the ones that do not. `npm run
// format` runs it; with --check, which `npm run check:format` passes, it only fails when the
// program is not in that form. Node runs this file as it is, so it has only types that Node can
// strip.

const FILE = 'src/validation/shacl/core-worker-source.ts';
const START = 'export const coreWorkerSource = String.raw`';
const END = '`;';

const text = readFileSync(FILE, 'utf8');
const start = text.indexOf(START) + START.length;
const end = text.lastIndexOf(END);
if (start < START.length || end < start)
  throw new Error(`${FILE}: the template of the worker is gone`);

/** The substitutions of the template, in order, and the program with a name in place of each. */
function withNames(template: string): { program: string; substitutions: string[] } {
  const substitutions: string[] = [];
  let program = '';
  let from = 0;
  for (let at = template.indexOf('${'); at >= 0; at = template.indexOf('${', from)) {
    let depth = 0;
    let close = at + 1;
    for (; close < template.length; close += 1) {
      if (template[close] === '{') depth += 1;
      else if (template[close] === '}' && --depth === 0) break;
    }
    substitutions.push(template.slice(at, close + 1));
    program += template.slice(from, at) + nameOf(substitutions, substitutions.length - 1);
    from = close + 1;
  }
  return { program: program + template.slice(from), substitutions };
}

/** A name as long as the substitution it stands for, so that the formatter measures the real line. */
function nameOf(substitutions: string[], index: number): string {
  const name = `__substitution_${index}_`;
  return name.padEnd(substitutions[index]!.length, '_');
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

const WIDTH = (
  JSON.parse(readFileSync('biome.json', 'utf8')) as { formatter: { lineWidth: number } }
).formatter.lineWidth;
const template = text.slice(start, end);
const firstLine = text.slice(0, start).split('\n').length;
const longComments = template
  .split('\n')
  .map((line, index) => [line, firstLine + index] as const)
  .filter(([line]) => line.length > WIDTH && /^\s*(\/\/|\/\*|\*)/.test(line))
  .map(([, number]) => `${FILE}:${number}: a comment line longer than ${WIDTH} characters`);
if (longComments.length > 0) {
  process.stderr.write(`${longComments.join('\n')}\n`);
  process.exitCode = 1;
}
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
