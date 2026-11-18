import { describe, expect, it } from 'vitest';

import { dtoParameters, hasValidationRules } from '../scripts/dto-validation-metadata';
import { TripleQueryDto } from '../src/api/triples/triples.contracts';
import { AppModule } from '../src/app.module';

// The global ValidationPipe finds a DTO through the design:paramtypes metadata of the route handler.
// Without it (a transform that emits no decorator metadata, or a parameter typed as an interface)
// the pipe sees Object and silently validates nothing. This checks the app as the tests compile it;
// `npm run check:build` checks the tsc build the same way (scripts/check-build-metadata.ts).
describe('DTO validation metadata', () => {
  it('resolves every whole @Body() and @Query() parameter to a class-validator DTO', () => {
    const parameters = dtoParameters(AppModule);
    const unvalidated = parameters.filter((parameter) => !hasValidationRules(parameter.type));

    expect(parameters.length).toBeGreaterThan(0);
    expect(parameters).toContainEqual({
      route: 'TriplesController.findTriples',
      source: 'query',
      type: TripleQueryDto,
    });
    expect(unvalidated.map((parameter) => `${parameter.route} (${parameter.source})`)).toEqual([]);
  });
});
