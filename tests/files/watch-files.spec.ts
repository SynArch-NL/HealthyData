import { EventEmitter } from 'node:events';
import { type FSWatcher, watch } from 'node:fs';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { watchFiles } from '../../src/infrastructure/files/watch-files';

// watchFiles gives its warnings to the log of TlsContextService and of DatabaseService, which write
// them as they are (#214, #88).

vi.mock('node:fs', async (actual) => ({
  ...(await actual<typeof import('node:fs')>()),
  watch: vi.fn(),
}));

/** Controls, format characters and separators, line feed included: a log line holds none of them raw. */
const DISGUISING = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** An error whose message has a line break, a bidirectional override and more than 256 characters. */
const refused = (): Error => new Error(`refused: x\u202e\n[Nest] forged ${'z'.repeat(300)}`);
/** Its message as a log line writes it: escaped, and cut to 256 characters. */
const REFUSED_IN_LOG = `refused: x\\u202e\\u000a[Nest] forged ${'z'.repeat(230)}…[truncated]`;

describe('the warnings of watchFiles', () => {
  afterEach(() => {
    vi.mocked(watch).mockReset();
  });

  it('write the error of a folder that cannot be watched on one line, escaped and cut', () => {
    vi.mocked(watch).mockImplementation(() => {
      throw refused();
    });
    const warn = vi.fn();
    watchFiles(['/certs/tls.crt'], () => undefined, warn).close();

    expect(warn.mock.calls).toEqual([
      [`Cannot watch /certs (${REFUSED_IN_LOG}); checking every 10 s`],
    ]);
    expect(warn.mock.calls[0]![0]).not.toMatch(DISGUISING);
  });

  it('write the error of a watch that fails on one line, escaped and cut', () => {
    const watcher = Object.assign(new EventEmitter(), {
      unref: () => watcher,
      close: () => undefined,
    });
    vi.mocked(watch).mockReturnValue(watcher as unknown as FSWatcher);
    const warn = vi.fn();
    const files = watchFiles(['/certs/tls.crt'], () => undefined, warn);
    watcher.emit('error', refused());
    files.close();

    expect(warn.mock.calls).toEqual([
      [`Watching /certs failed (${REFUSED_IN_LOG}); checking every 10 s`],
    ]);
    expect(warn.mock.calls[0]![0]).not.toMatch(DISGUISING);
  });
});
