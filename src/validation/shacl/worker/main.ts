import type { WorkerRequest } from './protocol';
import { validate } from './validate';

// The program of the validation process, a child process of HD (ADR 0012). It gets a validation
// over the IPC channel and sends the answer back. It runs no code of the caller. It ends when its
// channel to HD closes: at once when it is idle, and after its validation when it is busy, which
// does not end when HD ends abruptly (ADR 0012); a channel that closed while it was starting leaves
// nothing that keeps it running.

process.on('disconnect', () => process.exit(0));
// One message per turn of the event loop, as a worker thread's port delivered them: an error that
// ends the process ends it before the next message is read.
process.on('message', (message) =>
  setImmediate(() => validate(message as WorkerRequest, (response) => process.send!(response))),
);
