// Checks that the tsc build emits the decorator metadata the global ValidationPipe needs to find a
// DTO. `npm run check:build` runs the compiled copy of this script (dist/scripts) after
// `npm run build`, so AppModule below is the app as `npm start` runs it. The tests check the same
// through SWC (tests/dto-validation-metadata.spec.ts) and never load the build; that spec also runs
// this script from source under @swc-node/register, the runner of `npm run dev`. Run from source
// through tsx, which emits no metadata, it fails.
import { TripleQueryDto } from '../src/api/triples/triples.contracts';
import { AppModule } from '../src/app.module';
import { dtoParameters, hasValidationRules } from './dto-validation-metadata';

const parameters = dtoParameters(AppModule.forRoot());
const findTriples = parameters.find(
  (parameter) =>
    parameter.route === 'TriplesController.findTriples' && parameter.source === 'query',
);

const describeType = (type: unknown): string =>
  typeof type === 'function' ? type.name || 'an anonymous class' : String(type);

const problems = [
  ...(parameters.length === 0 ? ['no whole @Body() or @Query() parameter found'] : []),
  ...(findTriples?.type === TripleQueryDto
    ? []
    : [
        `TriplesController.findTriples (query) resolves to ${describeType(findTriples?.type)}, not TripleQueryDto`,
      ]),
  ...parameters
    .filter((parameter) => parameter !== findTriples && !hasValidationRules(parameter.type))
    .map(
      (parameter) =>
        `${parameter.route} (${parameter.source}) resolves to ${describeType(parameter.type)}, which has no validation rules`,
    ),
];

if (problems.length > 0) {
  process.stderr.write(
    `DTO validation would be skipped:\n${problems.map((problem) => `- ${problem}\n`).join('')}`,
  );
  process.exitCode = 1;
} else {
  process.stdout.write(
    `Decorator metadata: ${parameters.length} @Body() and @Query() parameters resolve to validated DTOs.\n`,
  );
}
