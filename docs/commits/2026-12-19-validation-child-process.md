# The validation runs in a child process of HD

## Summary

A validation that ran out of the worker's heap could end HD's whole process instead of answering `503` `ValidationResourceLimit` ([#248](https://github.com/SynArch-NL/HealthyData/issues/248)).

When a worker thread reaches its heap limit, Node terminates it. If the allocation in progress still fails, V8 ends the process the worker runs in. The validator is built on `Map`s and `Set`s, and their growth at the limit does exactly that.

[ADR 0012](../architecture/adr-0012-validation-in-a-child-process.md), decided by the owner on #248, moves the validation into a child process of HD. Running out of its heap now ends only that process. HD answers `503` and starts a new process for the next validation.

## Changes included

- `src/validation/shacl/core-validation.service.ts`:
  - `startWorker` spawns `process.execPath` instead of a worker thread, with these settings:
    - `--max-old-space-size` from `SHACL_WORKER_MAX_OLD_GENERATION_MB`;
    - `--stack-size=3904`, the stack a worker thread had;
    - the program on its standard input;
    - an IPC channel with `serialization: 'advanced'`;
    - an environment of only `TZ`, `LANG` and `LC_*` (`workerEnvironment`).
  - A validation listens for the process's `close`, and answers by what `ProcessErrorOutput` read from its standard error:
    - out of its heap: `ValidationResourceLimit`;
    - an error line, a crash signal or an exit code: a `ValidationEngineFailure`;
    - a signal that stops it, or its own end when its channel closed: a retryable `ValidationEngineFailure` (`stoppedFromOutside`).
  - `ProcessErrorOutput` notes the heap error anywhere in the stream, because V8 writes it before a native stack trace that can be longer than the 4,096 characters kept.
  - A timeout and the shutdown end the process with `SIGKILL`.
  - A process that does not start answers one engine failure: one whose start Node throws (as for `ENOMEM`), one that has no channel and whose `error` follows (`EMFILE`, `ENFILE`), and one whose command is missing. A validation that cannot be sent because the process's channel has closed is a retryable one: a retry starts a new process.
- `src/validation/shacl/core-worker-source.ts`:
  - the program uses `process.on('message')` and `process.send` instead of `parentPort`;
  - it ends when its channel closes, at once when it is idle and after its validation when it is busy;
  - it handles each message in its own turn of the event loop, as a worker thread's port delivered them. Without that, an error that ends the process could come after the next message had started.
- `tests/validation/worker-recovery.spec.ts` and `tests/validation/report-contract.spec.ts`: the tests stop and crash the process instead of the thread. A crash is not retryable, and a stop is. A test stops the process while two messages wait, so that both arrive in one read: the crash of the first ends it before the second validation starts. It does not run on Windows, which has no `SIGSTOP`.
- `tests/validation/worker-process.spec.ts` (new):
  - a validation that runs out of a 64 MiB heap answers `503` `ValidationResourceLimit`, and the next one runs in a new process;
  - the process gets the heap, the stack and none of HD's environment;
  - a process that does not start answers `503` once, and the next validation starts one, for a missing command, a start without file descriptors and a start that throws;
  - which ends may be retried;
  - it ends when its channel closes;
  - `ProcessErrorOutput` tells the heap error, also behind a long stack trace and across chunks.
- `docker-compose.yml`: HD's service keeps no core dumps (`ulimits: core: 0`). A process that runs out of its heap aborts, and its core would hold the validated data.
- `docs/architecture/adr-0012-validation-in-a-child-process.md` (new), and its row in the decision index.
- `AGENTS.md`, `README.md` ("SHACL Core validation"), `docs/api/api-layer.md` and `.env.example`: the worker is a child process, and only a worker stopped by a signal is retryable. The README gives the memory of both processes, and the core limit.

## Verification

- `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents`: pass.
- `npm test` against a disposable PostgreSQL 16: 1,691 tests passed, 104 files.
- `npm run check:mutations`: 14 of 14 mutations rejected.
- **The crash, before and after.** Full validations of synthetic data at a heap of 2,048 MiB, with shapes using `sh:datatype`, `sh:class`, `sh:in`, `sh:pattern` and `sh:nodeKind`, and resources with links and typed and language-tagged literals:
  - before, 600,000 to 1,200,000 triples, two runs per size: 3 of 10 ended the process (exit 134, `Reached heap limit Allocation failed`);
  - after, 1,000,000 triples: three of three answered `503` `ValidationResourceLimit`, and the process went on.
- **The mechanism.** A worker that grows a single `Map` or `Set` to its limit ended the process in every run at 256 and 512 MiB. Many `Map`s ended it at 512 and 1,024 MiB. Arrays answered `ERR_WORKER_OUT_OF_MEMORY`.
- **Time and memory**, at 250,000 triples and 1,024 MiB:
  - the worker thread took 5.7–5.8 s, the child process 5.7–6.1 s;
  - HD's process peaked at 1,253 MiB before; after, HD's process peaked at 355–405 MiB and the child at about 1,045 MiB.
- **The same answers as the worker thread**, on `main` and on this branch:
  - a JSON shape of 10,000 `in` values validates on both;
  - one of 30,000 or 50,000 runs out of the default heap on both;
  - a stored `sh:in` list of 50,000 values runs out of the default heap on both;
  - chains of 3,000 and 5,000 nested `sh:node` shapes validate on both;
  - one of 6,000 answers an engine failure on both.
  - Without `--stack-size`, the child failed at 3,000.
- Review: three reviewers, for correctness, security, and tests and documentation, and a fourth agent that tried to refute each finding. No P0, P1 or P2 finding survived. Ten P3 findings and nits did, and this pull request fixes them:
  - a busy child outlives HD when HD ends abruptly: the ADR, the program's comment and the test of the channel's close no longer claim otherwise, and the ADR says who ends it;
  - a crash signal, such as `SIGSEGV` with a small system stack, was answered as retryable: now only a stop signal is, as the documents said;
  - a start without file descriptors answered a raw `500`, and one that Node throws did too: both answer `503` now;
  - every heap exhaustion aborts the child, so a host that keeps core dumps would keep its data: the stack sets HD's core limit to 0, and the ADR and the README say so;
  - the crash test did not check that the answer is not retryable, and the handling of one message per turn had no test that does not depend on timing: both are tested now, and each new test fails when its fix is undone;
  - the memory figures, "none of HD's environment", the stack limit of "HD's image", and a stubbed environment that a failing test would have left: corrected.

  Not done: a test of the depth of nested shapes. The test of the `--stack-size` argument fails when the argument is removed, and without it a 3,000-deep chain failed.

## Remarks

- Both processes together peak at up to about 1,450 MiB (HD 360–405 MiB, the child 1,045 MiB; the two peaks need not coincide), about 200 MiB more than the 1,253 MiB of the one process: the second process, and the message in transit. That is slightly more than the 1.5 GB (1,430 MiB) that a deployment plans since [#151](2026-12-19-request-bounds.md); one that is sized that tightly plans 1.6 GB.
- The child's stack relies on the operating system giving its main thread at least about 4 MiB. Linux gives 8 MiB by default, and so does the container runtime of the Docker stack (`ulimit -s` 8,192, hard limit unlimited); an image sets no such limit.
- The program is still JavaScript in a string; [#141](https://github.com/SynArch-NL/HealthyData/issues/141) makes it code of its own.
