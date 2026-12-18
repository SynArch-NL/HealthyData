import { expect } from 'vitest';

/** What a check may find: `known` violations under their issue, and findings `accepted` for the reason given. */
interface Expected {
  known?: Record<string, string[]>;
  accepted?: Record<string, string>;
}

/** The lines of `lines` that `other` lacks; a line that occurs twice counts twice. */
function without(lines: readonly string[], other: readonly string[]): string[] {
  const rest = [...other];
  return lines.filter((line) => {
    const index = rest.indexOf(line);
    if (index >= 0) rest.splice(index, 1);
    return index < 0;
  });
}

/** Fails on a violation that is not listed, and on a listed one that is gone: its line goes with it, so the lists only get shorter. */
export function expectOnly(found: string[], { known = {}, accepted = {} }: Expected): void {
  const expected = [...Object.values(known).flat(), ...Object.keys(accepted)];
  expect({
    newViolations: without(found, expected),
    listedButGone: without(expected, found),
  }).toEqual({ newViolations: [], listedButGone: [] });
}
