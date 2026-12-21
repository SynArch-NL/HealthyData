import { type FSWatcher, watch } from 'node:fs';
import { dirname } from 'node:path';

import { errorMessage } from '../../common/errors/error-message';
import { boundedText, escapeLogText } from '../../common/log-text';

export interface FileWatch {
  close(): void;
}

export interface WatchFilesOptions {
  /** Wait this long after the last event: a renewal touches several files in a row. */
  debounceMs?: number;
  /** Call `onChange` this often anyway: bind mounts on some platforms deliver no file events. */
  pollMs?: number;
}

const DEFAULT_DEBOUNCE_MS = 500;
const DEFAULT_POLL_MS = 10_000;

/**
 * Calls `onChange` when the given files may have changed: after events in their folders (renewals
 * replace a file by rename or rewrite it, and both show on the folder) and periodically. It does
 * not compare content; `onChange` does, so it must be cheap for unchanged files. The timers do not
 * keep the process alive.
 */
export function watchFiles(
  files: readonly string[],
  onChange: () => void,
  warn: (message: string) => void,
  options: WatchFilesOptions = {},
): FileWatch {
  const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  const watchers: FSWatcher[] = [];
  let debounce: NodeJS.Timeout | undefined;

  const schedule = () => {
    clearTimeout(debounce);
    debounce = setTimeout(onChange, debounceMs);
    debounce.unref();
  };

  for (const directory of new Set(files.map((file) => dirname(file)))) {
    try {
      const watcher = watch(directory, schedule);
      watcher.on('error', (error) =>
        warn(
          `Watching ${directory} failed (${escapeLogText(boundedText(error.message))}); checking every ${pollMs / 1000} s`,
        ),
      );
      watcher.unref();
      watchers.push(watcher);
    } catch (error: unknown) {
      warn(
        `Cannot watch ${directory} (${escapeLogText(boundedText(errorMessage(error)))}); checking every ${pollMs / 1000} s`,
      );
    }
  }

  const poll = setInterval(onChange, pollMs);
  poll.unref();

  return {
    close() {
      for (const watcher of watchers) {
        watcher.close();
      }
      clearInterval(poll);
      clearTimeout(debounce);
    },
  };
}
