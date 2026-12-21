// shacl-engine ships no types. Its own sh:qualifiedValueShape, which
// tests/validation/qualified-value-shapes.spec.ts compares with the worker's; the test gives it a type.
declare module 'shacl-engine/lib/validations/shape.js' {
  export const compileQualifiedShape: unknown;
}
