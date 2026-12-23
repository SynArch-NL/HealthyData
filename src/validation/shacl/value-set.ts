import { createHash } from 'node:crypto';

/**
 * The longest value that a {@link ValueSet} keys a map by as it is, and the longest key that
 * `termKey` (core-incremental.ts) gives; a longer value is keyed by its digest. So a lookup takes
 * time in proportion to the length of the value that it looks up, whatever the other values are.
 */
export const VALUE_KEY_MAX_LENGTH = 1000;

/** The SHA-256 digest of the UTF-16 code units of a string, in base64 (44 characters). */
export function valueDigest(value: string): string {
  return createHash('sha256').update(value, 'utf16le').digest('base64');
}

/** What a {@link ValueSet} lets a reader see. */
export interface ReadonlyValueSet extends Iterable<string> {
  readonly size: number;
  has(value: string): boolean;
}

/**
 * Strings, each numbered by the order in which it was first added, and iterated in that order. A
 * string of at most {@link VALUE_KEY_MAX_LENGTH} characters is its own key; a longer one is keyed
 * by its digest ({@link valueDigest}), worked out once for each lookup, and the strings under a
 * digest are compared with it in full. No key is longer than that maximum, so that a lookup takes
 * time in proportion to the length of the string that it looks up.
 */
export class ValueSet implements ReadonlyValueSet {
  private readonly values: string[] = [];
  private readonly short = new Map<string, number>();
  private readonly long = new Map<string, number[]>();

  constructor(values: Iterable<string> = []) {
    for (const value of values) this.add(value);
  }

  get size(): number {
    return this.values.length;
  }

  /** The number of `value`, which it gets when it is first added. */
  add(value: string): number {
    if (value.length <= VALUE_KEY_MAX_LENGTH) {
      let number = this.short.get(value);
      if (number === undefined) this.short.set(value, (number = this.push(value)));
      return number;
    }
    const digest = valueDigest(value);
    const numbers = this.long.get(digest);
    const found = numbers?.find((number) => this.values[number] === value);
    if (found !== undefined) return found;
    const number = this.push(value);
    if (numbers) numbers.push(number);
    else this.long.set(digest, [number]);
    return number;
  }

  /** The number of `value`, or `undefined` when it has not been added. */
  find(value: string): number | undefined {
    if (value.length <= VALUE_KEY_MAX_LENGTH) return this.short.get(value);
    return this.long.get(valueDigest(value))?.find((number) => this.values[number] === value);
  }

  has(value: string): boolean {
    return this.find(value) !== undefined;
  }

  /** The string numbered `number`. */
  at(number: number): string | undefined {
    return this.values[number];
  }

  [Symbol.iterator](): Iterator<string> {
    return this.values[Symbol.iterator]();
  }

  private push(value: string): number {
    this.values.push(value);
    return this.values.length - 1;
  }
}
