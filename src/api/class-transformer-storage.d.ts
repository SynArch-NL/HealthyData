// class-transformer exports its metadata storage only from its build directories; the types are its
// own. `request-body-shape.ts` and tests/dto-validation-metadata.spec.ts read a field's `@Type()`.
declare module 'class-transformer/cjs/storage' {
  export { defaultMetadataStorage } from 'class-transformer/types/storage';
}
