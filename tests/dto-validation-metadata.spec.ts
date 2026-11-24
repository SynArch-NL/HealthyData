import { defaultMetadataStorage } from 'class-transformer/cjs/storage';
import { getMetadataStorage } from 'class-validator';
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

  it('marks every nested DTO field as required (@IsDefined) or optional, so a missing one answers 400', () => {
    // @ValidateNested alone lets an absent field through to the mapper, where it is a TypeError (500).
    type Constructor = new (...args: never[]) => unknown;
    const seen = new Set<Constructor>();
    const unmarked: string[] = [];
    const visit = (dto: Constructor): void => {
      if (seen.has(dto)) return;
      seen.add(dto);
      const metadata = getMetadataStorage().getTargetValidationMetadatas(dto, '', true, false);
      const types = (property: string) => new Set(metadata.filter((rule) => rule.propertyName === property).map((rule) => rule.name ?? rule.type));
      for (const property of new Set(metadata.filter((rule) => rule.type === 'nestedValidation').map((rule) => rule.propertyName))) {
        const rules = types(property);
        const conditional = metadata.some((rule) => rule.propertyName === property && rule.type === 'conditionalValidation');
        if (!rules.has('isDefined') && !conditional) unmarked.push(`${dto.name}.${property}`);
        const nested = defaultMetadataStorage.findTypeMetadata(dto, property)?.typeFunction() as Constructor | undefined;
        if (nested) visit(nested);
      }
    };
    for (const parameter of dtoParameters(AppModule)) visit(parameter.type as Constructor);

    expect(seen.size).toBeGreaterThan(5);
    expect(unmarked).toEqual([]);
  });
});
