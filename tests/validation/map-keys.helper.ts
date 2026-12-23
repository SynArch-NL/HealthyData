/** The strings that a run keyed a Map or a Set by, and what the run returned. */
export interface Keyed<T> {
  readonly keys: string[];
  readonly result: T;
}

/**
 * Records the strings that a Map or a Set takes as keys, through `Map.prototype.set` and
 * `Set.prototype.add` (which their constructors call too), from now until the returned function
 * stops the recording and gives them.
 */
function record(): () => string[] {
  const keys: string[] = [];
  const { add } = Set.prototype;
  const { set } = Map.prototype;
  Set.prototype.add = function (this: Set<unknown>, value: unknown) {
    if (typeof value === 'string') keys.push(value);
    return add.call(this, value);
  };
  Map.prototype.set = function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
    if (typeof key === 'string') keys.push(key);
    return set.call(this, key, value);
  };
  return () => {
    Set.prototype.add = add;
    Map.prototype.set = set;
    return keys;
  };
}

/** The strings that `run` keys a Map or a Set by, and what it returns. */
export function keysOf<T>(run: () => T): Keyed<T> {
  const stop = record();
  let keys: string[];
  let result: T;
  try {
    result = run();
  } finally {
    keys = stop();
  }
  return { keys, result };
}

/** The strings that `run` keys a Map or a Set by until its promise settles, and its value. */
export async function keysOfAsync<T>(run: () => Promise<T>): Promise<Keyed<T>> {
  const stop = record();
  let keys: string[];
  let result: T;
  try {
    result = await run();
  } finally {
    keys = stop();
  }
  return { keys, result };
}

/** The length of the longest of `keys`, 0 for none. */
export const longest = (keys: readonly string[]): number =>
  keys.reduce((length, key) => Math.max(length, key.length), 0);
