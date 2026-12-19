/**
 * A value that the RDF or XSD rules of HD refuse, such as a date-time without a time zone or a
 * relative IRI where an absolute one is needed. The domain throws it instead of an HTTP exception,
 * so that it stays free of Nest; `asHttpError` (`src/common/errors/http-error.util.ts`) turns it
 * into a `400` with its message wherever HD answers or records an error.
 */
export class InvalidValueError extends Error {
  override readonly name = 'InvalidValueError';
}
