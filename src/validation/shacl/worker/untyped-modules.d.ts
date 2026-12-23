// The SHACL engine and the RDF/JS packages that the validation worker imports ship no types; these
// declarations let them be imported, untyped. engine.ts gives what the worker reads of them a type,
// and tests/validation/engine-fields.spec.ts checks that the engine's objects still have it.
declare module 'shacl-engine';
declare module 'shacl-engine/lib/compareTerms.js';
declare module 'shacl-engine/lib/Context.js';
declare module 'shacl-engine/lib/Shape.js';
declare module 'grapoi';
declare module '@rdfjs/data-model';
declare module '@rdfjs/dataset';
declare module '@rdfjs/to-ntriples';
