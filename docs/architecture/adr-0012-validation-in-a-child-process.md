# ADR 0012: The validation runs in a child process of HD

- Status: accepted (2026-12-19; decision 1 amended 2026-12-20, [#141](https://github.com/SynArch-NL/HealthyData/issues/141): the process runs the program from its own file)
- Date: 2026-12-19
- Related: [#248](https://github.com/SynArch-NL/HealthyData/issues/248), `src/validation/shacl/core-validation.service.ts`, `src/validation/shacl/worker/main.ts`, [API layer, "Limits of a validation"](../api/api-layer.md#limits-of-a-validation), [ADR 0010](adr-0010-reference-production-image.md)

## Context

HD validated in one worker thread, whose heap `resourceLimits` bounded to `SHACL_WORKER_MAX_OLD_GENERATION_MB`. A validation that needs more memory than that is meant to answer `503` `ValidationResourceLimit` and leave HD running.

In a worker thread, that is not guaranteed. When a worker reaches its heap limit, Node gives it a little more room and terminates it, which gives `ERR_WORKER_OUT_OF_MEMORY`. If the allocation in progress still fails, V8 ends the whole process. The validator is built on `Map`s and `Set`s. Measured on #248:
- a worker in which a `Map` or a `Set` grows to the limit ended the process in every run, at 256 and at 512 MiB;
- full validations at 2,048 MiB of 600,000 to 1,200,000 triples ended HD in 3 of 10 runs, and answered `503` in the others.

Every client of that HD lost it until it was restarted.

## Decision

1. **The validation program runs in a child process of HD instead of a worker thread.** HD starts it with its own Node executable (`process.execPath`) when the first validation comes, with these settings:
   - the heap of `SHACL_WORKER_MAX_OLD_GENERATION_MB` (`--max-old-space-size`);
   - the stack of a worker thread (`--stack-size=3904`: Node's 4 MiB less the 192 KiB at which V8 stops).

   The process runs the program of `src/validation/shacl/worker/main.ts`, compiled with the rest of HD, from its file: the build runs `worker/main.js` beside the compiled service; from the TypeScript sources, in `npm run dev` and the tests, it runs `worker/main.ts` through `@swc-node/register`, the hook that `npm run dev` runs HD with, which Node finds from the working directory. (Until 2026-12-20 the program was JavaScript in a string, which the process read from its standard input.) It gets each validation over the IPC channel, with V8's serialization, as a worker thread's port did. It handles one message per turn of its event loop.
2. **Everything else stays.** There is one process, with the same queue, time limits, report limits and capabilities, and the setting keeps its name.
3. **A process that ends during a validation answers by why it ended:**
   - out of its heap, which V8 writes to its standard error: `503` `ValidationResourceLimit`;
   - an error, a crash signal such as `SIGSEGV` or `SIGABRT`, or an exit code: `503` `ValidationEngineFailure`, not retryable, because a new process would end the same way;
   - a signal that stops it (`SIGTERM`, `SIGKILL`, `SIGINT`, `SIGHUP`), as at shutdown, or its own end when its channel closed: a retryable `ValidationEngineFailure`. The system's out-of-memory killer also stops a process with `SIGKILL`.

   A process that does not start answers one `ValidationEngineFailure`, also when the system has no file descriptors or memory for it.

   The next validation starts a new process.
4. **The process gets none of HD's settings.** Its environment holds only `TZ`, `LANG` and `LC_*`, so not the database password or the clients. It ends when its channel to HD closes: at once when it is idle, and after its validation when it is busy.

## Consequences

- **A validation that runs out of its heap ends only the child.** HD answers `503` and goes on. Of three full validations of 1,000,000 triples at 2,048 MiB, all three ended the child, and HD answered each.
- **Time is unchanged.** A full validation of 250,000 triples took 5.7–6.1 s, against 5.7–5.8 s in the worker thread.
- **Memory is split over two processes.** At 250,000 triples and the default heap, HD's process peaked at about 360 MiB and the child at about 1,045 MiB: at most about 1,400 MiB together, as the two peaks need not coincide, against about 1,250 MiB in one process before. A container's memory limit counts both. When the system must end a process for memory, the child is the larger one.
- **A busy child can outlive HD.** When HD ends abruptly (`SIGKILL`, a crash) during a validation, the child goes on until the validation is done, without HD's time limit. A validation that does not end, such as a backtracking `sh:pattern`, goes on until something ends the process. In HD's image, HD is the container's first process, so the end of the container ends the child as well; so does a service manager that stops HD's whole process group or control group. A deployment that runs HD under a supervisor that ends only HD's own process stops the child itself.
- **Running out of the heap aborts the child.** V8 ends it with `SIGABRT`. A system that keeps core dumps writes one for each such validation, of about the heap's size, with the validated data in it. The Docker stack sets HD's core limit to 0 (`ulimits: core: 0`); an installation that keeps core dumps does the same for HD.
- **The container runs a second `node` process.** It runs only while HD runs, and only after the first validation. The image's first process is still `node dist/src/main.js` ([ADR 0010](adr-0010-reference-production-image.md)).
- **The child's stack relies on the operating system.** Its main thread needs at least about 4 MiB of stack. Linux gives 8 MiB by default (`ulimit -s`), and so does the container runtime of the Docker stack; an image sets no such limit. There, shapes nested as deep as in the worker thread validate: 5,000 nested `sh:node` shapes, while 6,000 answer an engine failure in both. With a smaller system stack, a deeper validation ends the child instead of failing in the engine; HD still answers `503`.
- **The program is typed code, which the process runs from its file** (amended 2026-12-20, [#141](https://github.com/SynArch-NL/HealthyData/issues/141)). It was JavaScript in a string, so that its imports of the ESM-only engine stayed native ESM imports in the CommonJS build. Node 22 loads an ESM-only package through `require`, so the program imports the engine as the rest of HD imports its packages, and the compiler checks it with the rest. A file is what a child process runs without a build step of its own: from the sources the process needs the hook that compiles TypeScript, which is a development dependency, there wherever the sources are. The hook adds about 0.2 s to the process's start and keeps about 19 MiB of heap, which count against the validation's time and heap limits: after garbage collection, with the engine loaded, the process holds about 24 MiB from the sources against 5 MiB from the build. The build and the reference image run JavaScript, without the hook, and are unaffected. The program uses `process.on('message')` and `process.send`.

## Options considered

- **Keep the worker thread, with a margin.** Set the hard `resourceLimits` above the configured heap, and let HD terminate the worker when its heap (`worker.getHeapStatistics()`) passes the setting. This makes the crash rarer but does not rule it out. Not chosen (decision of the owner, 2026-12-19, #248).
- **Bound what reaches the worker more tightly,** by an estimate of the memory a validation needs. A validation within the estimate can still reach the limit. Not chosen, for the same reason.
- **A worker thread inside a child process,** which would keep the worker's own stack without the operating system. Each validation's data would be copied once more. Not chosen: the stack setting gives the same depth.
