import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { MUTATIONS, occurrences } from '../scripts/check-mutations.mjs';

// `npm run check:mutations` breaks the core on purpose and expects the suite to notice. That takes
// minutes, so here only: its list still fits the code.
describe('The mutation sample', () => {
  it.each(MUTATIONS.map((mutation) => [mutation.name, mutation] as const))(
    '%s: its text occurs once, and its tests exist',
    (_name, mutation) => {
      expect(occurrences(mutation)).toBe(1);
      expect(mutation.tests.filter((file) => !existsSync(file))).toEqual([]);
    },
  );
});
