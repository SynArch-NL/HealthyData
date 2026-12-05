// class-transformer exports its metadata storage only from its build directories; the types are its own.
declare module 'class-transformer/cjs/storage' {
  export { defaultMetadataStorage } from 'class-transformer/types/storage';
}
