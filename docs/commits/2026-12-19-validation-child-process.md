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
    - an error line: a `ValidationEngineFailure`;
    - otherwise: a retryable `ValidationEngineFailure`.
  - `ProcessErrorOutput` notes the heap error anywhere in the stream, because V8 writes it before a native stack trace that can be longer than the 4,096 characters kept.
  - A timeout and the shutdown end the process with `SIGKILL`.
  - A process that does not start answers one engine failure. A validation that cannot be sent because the process's channel has closed is a retryable one: a retry starts a new process.
- `src/validation/shacl/core-worker-source.ts`:
  - the program uses `process.on('message')` and `process.send` instead of `parentPort`;
  - it ends when its channel closes;
  - it handles each message in its own turn of the event loop, as a worker thread's port delivered them. Without that, an error that ends the process could come after the next message had started.
- `tests/validation/worker-recovery.spec.ts` and `tests/validation/report-contract.spec.ts`: the tests stop and crash the process instead of the thread.
- `tests/validation/worker-process.spec.ts` (new):
  - a validation that runs out of a 64 MiB heap answers `503` `ValidationResourceLimit`, and the next one runs in a new process;
  - the process gets the heap, the stack and none of HD's environment;
  - a process that does not start answers `503` once, and the next validation starts one;
  - it ends when its channel closes;
  - `ProcessErrorOutput` tells the heap error, also behind a long stack trace and across chunks.
- `docs/architecture/adr-0012-validation-in-a-child-process.md` (new), and its row in the decision index.
- `AGENTS.md`, `README.md` ("SHACL Core validation") and `.env.example`: the worker is a child process. The README gives the memory of both processes.

## Verification

- `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build` and `npm run check:documents`: pass.
- `npm test` against a disposable PostgreSQL 16: 1,687 tests passed, 104 files.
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
- Review: the independent review of the pull request; its outcome follows with the commit of its fixes.

## Remarks

- Both processes together use about 150 MiB more than the one process did: the second process, and the message in transit. The 1.5 GB that a deployment plans since [#151](2026-12-19-request-bounds.md) holds them.
- The child's stack relies on the operating system giving its main thread at least about 4 MiB. Linux gives 8 MiB by default, and HD's image does too (`ulimit -s` 8,192, hard limit unlimited).
- The program is still JavaScript in a string; [#141](https://github.com/SynArch-NL/HealthyData/issues/141) makes it code of its own.
