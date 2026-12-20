import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// Breaks the core on purpose, one line at a time, and checks that the test suite notices (#154): the lock
// of each write path, the state hash of a transaction, the fallback of incremental validation, the shapes
// it keeps (#145) and the check of the scope shapes:write. A change that no test rejects means that a test
// lost its grip.
//
//   npm run check:mutations              all of them, a few minutes
//   npm run check:mutations -- lock      those whose name has the text
//
// It works on a copy of the working tree in the folder for temporary files, and needs the PostgreSQL of
// `npm test` (DB_*). Run it on demand, such as after a change to the tests or the code named below;
// `npm test` only checks that the lines are still there (tests/mutation-sample.spec.ts). Node runs this file
// as it is: tsx would end it, after Ctrl-C, before the copy is removed.

export interface Mutation {
  name: string;
  file: string;
  /** A text that occurs once in the file, and what replaces it. */
  from: string;
  to: string;
  /** The test files that have to notice. */
  tests: string[];
}

const TRIPLES = 'src/infrastructure/onedb-triples/triple.service.ts';
const CORE = 'src/validation/shacl/core-validation.service.ts';
const LOCK = ['tests/validation-lock.e2e-spec.ts'];
const SCOPE = ['tests/auth/shape-scope.spec.ts'];
const FALLBACK = ['tests/incremental-orchestration.e2e-spec.ts'];
const KEEP = ['tests/validation/shape-cache.spec.ts'];

export const MUTATIONS: Mutation[] = [
  {
    name: 'lock: one triple, and an item of a best-effort batch',
    file: TRIPLES,
    tests: LOCK,
    from: 'const tripleId = await this.core.underValidationLock((executor) =>',
    to: 'const tripleId = await this.databaseService.transaction((executor) =>',
  },
  {
    name: 'lock: an all-or-nothing batch',
    file: TRIPLES,
    tests: LOCK,
    from: 'const tripleIds = await this.core.underValidationLock(',
    to: 'const tripleIds = await this.databaseService.transaction(',
  },
  {
    name: 'lock: a transaction',
    file: TRIPLES,
    tests: LOCK,
    from: 'const result = await core.underValidationLock(',
    to: 'const result = await this.databaseService.transaction(',
  },
  {
    name: 'lock: an audit, and whatever else takes it through the validator',
    file: CORE,
    tests: ['tests/legacy-validation-lock.e2e-spec.ts', 'tests/bounded-waits.e2e-spec.ts'],
    from: 'const result = await this.database.exclusiveTransaction(validationLock, (executor) => {',
    to: 'const result = await this.database.transaction((executor) => {',
  },
  {
    name: 'state hash: a stale one commits',
    file: TRIPLES,
    tests: ['tests/core-transaction.e2e-spec.ts'],
    from: 'if (request.expectedStateHash && request.expectedStateHash !== hash)',
    to: 'if (false)',
  },
  {
    name: 'state hash: a commit without one',
    file: TRIPLES,
    tests: ['tests/core-rules.e2e-spec.ts'],
    from: 'if (!request.dryRun && !request.expectedStateHash)',
    to: 'if (false)',
  },
  {
    name: 'fallback: the stored shapes have changed',
    file: CORE,
    tests: FALLBACK,
    from: 'if (shapes.fingerprint !== fingerprint)',
    to: 'if (false)',
  },
  {
    name: 'fallback: shapes whose reads have no bound',
    file: CORE,
    tests: FALLBACK,
    from: 'if (!shapes.model.incremental)',
    to: 'if (false)',
  },
  {
    name: 'fallback: the write changes a shape',
    file: CORE,
    tests: FALLBACK,
    from: 'if (changed.some((triple) => isShapeChange(triple, shapes.model)))',
    to: 'if (false)',
  },
  {
    name: 'keep: the shapes of a write, before its verdict and its commit',
    file: CORE,
    tests: [...KEEP, ...FALLBACK],
    from: '    if (!result.valid) throw new ValidationFailedException(result);\n    this.keepOnCommit(executor, shapes);\n',
    to: '    if (shapes) this.shapes = shapes;\n    if (!result.valid) throw new ValidationFailedException(result);\n',
  },
  {
    name: 'keep: the shapes of a valid write, before its commit',
    file: CORE,
    tests: KEEP,
    from: 'if (write && shapes) write.shapes = shapes;',
    to: 'if (shapes) this.shapes = shapes;',
  },
  {
    name: 'scope: one triple, and an item of a best-effort batch',
    file: TRIPLES,
    tests: SCOPE,
    from: "    await this.assertShapeScope(executor, [inputTriple(input, 'pending-0')]);\n",
    to: '',
  },
  {
    name: 'scope: an all-or-nothing batch',
    file: TRIPLES,
    tests: SCOPE,
    from: '      await this.assertShapeScope(\n        executor,\n        preparedInputs.map((input, index) => inputTriple(input, `pending-${index}`)),\n      );\n',
    to: '',
  },
  {
    name: 'scope: a best-effort batch, before its first item',
    file: TRIPLES,
    tests: SCOPE,
    from: '    await this.assertShapeScope(\n      this.databaseService,',
    to: '    await (async (..._: unknown[]) => undefined)(\n      this.databaseService,',
  },
  {
    name: 'scope: a transaction',
    file: TRIPLES,
    tests: SCOPE,
    from: '      await this.assertShapeScope(executor, inserts, deletedTriples);\n',
    to: '',
  },
  {
    name: 'scope: the stored shapes do not count',
    file: TRIPLES,
    tests: SCOPE,
    from: ' ||\n      (await this.core.datasets.touchesStoredShapes(\n        executor,\n        changed.map((triple) => triple.subject.value),\n        listNodeSubjects(changed),\n      ));',
    to: ';',
  },
];

/** How often the text of a mutation occurs in its file: it has to be once. */
export function occurrences({ file, from }: Mutation, root = '.'): number {
  return readFileSync(join(root, file), 'utf8').replaceAll('\r\n', '\n').split(from).length - 1;
}

interface Report {
  numTotalTests: number;
  testResults: {
    name: string;
    status: string;
    message: string;
    assertionResults: { status: string; fullName: string }[];
  }[];
}

/** Runs test files in the copy; the titles of the tests that failed, or an error when a file did not run. */
function failedTests(copy: string, files: string[]): string[] {
  const output = join(copy, 'mutation-report.json');
  rmSync(output, { force: true });
  const { stderr, status, signal } = spawnSync(
    process.execPath,
    [
      'node_modules/vitest/vitest.mjs',
      'run',
      '--reporter=json',
      `--outputFile=${output}`,
      ...files,
    ],
    { cwd: copy, encoding: 'utf8', maxBuffer: 1 << 28 },
  );
  // Vitest ends with 0 or 1; anything else is Ctrl-C or a crash.
  if (signal || status === null || status > 1)
    throw new Error(`Vitest was stopped (${signal ?? status})`);
  if (!existsSync(output)) throw new Error(`Vitest gave no report:\n${stderr.slice(-2000)}`);
  const report = JSON.parse(readFileSync(output, 'utf8')) as Report;
  const broken = report.testResults.find(
    ({ status, assertionResults }) =>
      status === 'failed' && !assertionResults.some((test) => test.status === 'failed'),
  );
  if (broken || report.numTotalTests === 0)
    throw new Error(
      `The tests did not run. ${broken?.message || `Run them alone to see why, such as without their PostgreSQL: npx vitest run ${files.join(' ')}`}`,
    );
  return report.testResults.flatMap(({ assertionResults }) =>
    assertionResults.filter((test) => test.status === 'failed').map((test) => test.fullName),
  );
}

function copyWorkingTree(copy: string): void {
  const listed = spawnSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    { encoding: 'utf8' },
  );
  if (listed.status !== 0) throw new Error(`git ls-files failed: ${listed.stderr}`);
  for (const file of listed.stdout.split('\0')) {
    // Another repository in this one, such as a worktree, is listed as a folder.
    if (file && !file.endsWith('/') && file !== 'node_modules' && existsSync(file))
      cpSync(file, join(copy, file));
  }
  symlinkSync(resolve('node_modules'), join(copy, 'node_modules'), 'junction');
}

async function main(filter: string): Promise<number> {
  const chosen = MUTATIONS.filter(({ name }) => name.includes(filter));
  if (chosen.length === 0) throw new Error(`No mutation has "${filter}" in its name`);
  const copy = mkdtempSync(join(tmpdir(), 'hd-mutations-'));
  // With a listener, Ctrl-C ends the test run and not this process, so that the copy is removed. The
  // listener itself runs only when this function waits, so a Ctrl-C during the copying shows after it.
  let stopped = false;
  process.on('SIGINT', () => {
    stopped = true;
  });
  try {
    copyWorkingTree(copy);
    await new Promise((resume) => setImmediate(resume));
    if (stopped) throw new Error('Stopped');
    const before = failedTests(copy, [...new Set(chosen.flatMap(({ tests }) => tests))]);
    if (before.length)
      throw new Error(`These tests fail without a mutation:\n${before.join('\n')}`);
    let missed = 0;
    for (const mutation of chosen) {
      if (occurrences(mutation, copy) !== 1)
        throw new Error(`"${mutation.name}": its text does not occur once in ${mutation.file}`);
      const path = join(copy, mutation.file),
        original = readFileSync(path, 'utf8');
      writeFileSync(
        path,
        original.replaceAll('\r\n', '\n').replace(mutation.from, () => mutation.to),
      );
      const failed = failedTests(copy, mutation.tests);
      writeFileSync(path, original);
      if (failed.length === 0) missed++;
      console.log(
        failed.length
          ? `rejected  ${mutation.name}\n          by ${failed.length === 1 ? '' : `${failed.length} tests, such as `}"${failed[0]}"`
          : `MISSED    ${mutation.name}: ${mutation.tests.join(', ')} passed`,
      );
    }
    console.log(`${chosen.length - missed} of ${chosen.length} mutations rejected`);
    return missed ? 1 : 0;
  } finally {
    rmSync(join(copy, 'node_modules'), { force: true });
    rmSync(copy, { recursive: true, force: true });
  }
}

if (/check-mutations(\.mts)?$/.test(process.argv[1] ?? ''))
  process.exitCode = await main(process.argv[2] ?? '');
