import { BadRequestException } from '@nestjs/common';

import {
  IRI_TERMS,
  parseLiteralValue,
  type LiteralRow,
  type LiteralValue,
} from '../../domain/datatypes/literal-datatypes';
import { LEXICAL_PATTERNS, trimXsdWhitespace } from '../../domain/datatypes/lexical-patterns';
import {
  literalDatatypeOfPrefixed,
  normalizeRdfDatatype,
} from '../../domain/rdf/rdf-datatype-registry';
import { normalizeLanguageTag } from '../../domain/rdf/rdf-language-tag';
import {
  literalDatatypeOfLegacyName,
  type RdfTermType,
  type TripleRawDatatype,
  type TripleValueInput,
} from '../../domain/triples/triple-values';

interface TripleBodyComponentInput {
  type?: TripleRawDatatype;
  value?: boolean | number | string;
  term?: string;
  termType?: RdfTermType;
  datatype?: string;
  language?: string;
}

export function parseTripleBodyComponent(
  component: TripleBodyComponentInput,
  fieldName: 'subject' | 'predicate' | 'object',
): TripleValueInput {
  // The DTO refuses these already; a caller without the pipe gets the same answer.
  if (typeof component !== 'object' || component === null || Array.isArray(component)) {
    throw new BadRequestException(`${fieldName} must be an object`);
  }
  for (const field of ['type', 'value', 'term', 'termType', 'datatype', 'language'] as const) {
    if (component[field] === null) {
      throw new BadRequestException(`${fieldName}.${field} must not be null`);
    }
  }
  if (
    component.value !== undefined &&
    !['string', 'number', 'boolean'].includes(typeof component.value)
  ) {
    throw new BadRequestException(`${fieldName}.value must be a string, a number or a boolean`);
  }
  for (const field of ['type', 'value', 'term', 'termType', 'datatype', 'language'] as const) {
    assertStorableText(component[field], `${fieldName}.${field}`);
  }

  if (component.term !== undefined) {
    if (
      component.type !== undefined ||
      component.value !== undefined ||
      component.termType !== undefined ||
      component.datatype !== undefined ||
      component.language !== undefined
    ) {
      throw new BadRequestException(
        `${fieldName} term cannot be combined with legacy type/value or structured RDF literal fields`,
      );
    }

    return parseTurtleLikeTerm(component.term, fieldName);
  }

  if (
    component.termType !== undefined ||
    component.datatype !== undefined ||
    component.language !== undefined
  ) {
    if (component.type !== undefined) {
      throw new BadRequestException(
        `${fieldName} cannot combine legacy type with RDF termType/datatype/language input`,
      );
    }

    return parseStructuredRdfInput(component, fieldName);
  }

  if (component.type !== undefined || component.value !== undefined) {
    if (component.type === undefined || component.value === undefined) {
      throw new BadRequestException(
        `${fieldName} must provide both type and value in the legacy request form`,
      );
    }

    return parseLegacyComponent(component.type, component.value, fieldName);
  }

  throw new BadRequestException(
    `${fieldName} must provide either legacy type/value, a Turtle-like term, or structured RDF term input`,
  );
}

function parseStructuredRdfInput(
  component: TripleBodyComponentInput,
  fieldName: 'subject' | 'predicate' | 'object',
): TripleValueInput {
  if (component.termType === undefined) {
    throw new BadRequestException(
      `${fieldName} must provide termType when datatype or language is used`,
    );
  }

  if (component.value === undefined) {
    throw new BadRequestException(`${fieldName} must provide value together with termType`);
  }

  if (component.termType === 'iri') {
    if (component.datatype !== undefined) {
      throw new BadRequestException(`${fieldName} datatype is only allowed for literal RDF terms`);
    }

    if (component.language !== undefined) {
      throw new BadRequestException(`${fieldName} language is only allowed for literal RDF terms`);
    }

    return iriInput(component.value, `${fieldName}.value`);
  }

  if (component.language !== undefined) {
    if (typeof component.value !== 'string') {
      throw new BadRequestException(
        `${fieldName}.value must be a string lexical form when a language is supplied`,
      );
    }

    // RDF gives a literal with a language the datatype rdf:langString and no other.
    if (
      component.datatype !== undefined &&
      normalizeRdfDatatype(component.datatype) !== 'rdf:langString'
    ) {
      throw new BadRequestException(
        `${fieldName} cannot combine a language with datatype ${component.datatype.trim()}; a language-tagged literal has datatype rdf:langString`,
      );
    }

    return parseLanguageTaggedLiteral(component.value, component.language, fieldName);
  }

  if (component.datatype !== undefined) {
    if (typeof component.value !== 'string') {
      throw new BadRequestException(
        `${fieldName}.value must be a string lexical form when an RDF datatype is supplied`,
      );
    }

    return parseExplicitDatatypeLiteral(component.datatype, component.value, fieldName);
  }

  return inferLiteralFromJsonValue(component.value, fieldName);
}

/**
 * A structured literal without a datatype: a JSON boolean is an `xsd:boolean`, a JSON integer an
 * `xsd:integer`, and a string an `xsd:string`, as RDF defines a literal without a datatype and as
 * the term style and the legacy `string` store it, whatever it looks like (#140).
 */
function inferLiteralFromJsonValue(
  rawValue: boolean | number | string,
  fieldName: 'subject' | 'predicate' | 'object',
): TripleValueInput {
  const valueFieldName = `${fieldName}.value`;
  if (typeof rawValue === 'number') {
    if (!Number.isFinite(rawValue)) {
      throw new BadRequestException(`${valueFieldName} must be a finite JSON number`);
    }

    if (!Number.isInteger(rawValue)) {
      throw new BadRequestException(
        `${valueFieldName} looks like a non-integer numeric literal; use an explicit RDF datatype such as xsd:decimal, xsd:float or xsd:double to make it explicit`,
      );
    }
  }

  const datatype =
    typeof rawValue === 'boolean'
      ? 'xsd:boolean'
      : typeof rawValue === 'number'
        ? 'xsd:integer'
        : 'xsd:string';
  return literalInput(literalDatatypeOfPrefixed(datatype)!, rawValue, valueFieldName);
}

function parseTurtleLikeTerm(
  term: string,
  fieldName: 'subject' | 'predicate' | 'object',
): TripleValueInput {
  const normalizedTerm = term.trim();

  if (normalizedTerm.length === 0) {
    throw new BadRequestException(`${fieldName}.term must not be empty`);
  }

  if (normalizedTerm.startsWith('<') && normalizedTerm.endsWith('>')) {
    return iriInput(normalizedTerm.slice(1, -1), `${fieldName}.term`);
  }

  if (normalizedTerm.startsWith('"')) {
    return parseQuotedLiteralTerm(normalizedTerm, fieldName);
  }

  // Turtle's bare literals: `true` and `false` are booleans, digits an integer. They are lexical
  // forms, so only XSD's whitespace goes, as in the other styles: `trim()` also removes a no-break
  // space, which makes no such form in any style (#140).
  const token = trimXsdWhitespace(term);
  if (token === 'true' || token === 'false') {
    return literalInput(literalDatatypeOfPrefixed('xsd:boolean')!, token, `${fieldName}.term`);
  }

  if (LEXICAL_PATTERNS.integer.test(token)) {
    return literalInput(literalDatatypeOfPrefixed('xsd:integer')!, token, `${fieldName}.term`);
  }

  if (LEXICAL_PATTERNS.floatingPoint.test(token)) {
    throw new BadRequestException(
      `${fieldName}.term uses a non-integer numeric Turtle literal; use an explicit datatype such as xsd:decimal, xsd:float or xsd:double if that is intended`,
    );
  }

  throw new BadRequestException(
    `${fieldName}.term must be a supported Turtle-like IRI or literal token`,
  );
}

function parseQuotedLiteralTerm(
  term: string,
  fieldName: 'subject' | 'predicate' | 'object',
): TripleValueInput {
  const closingQuoteIndex = findClosingQuoteIndex(term);

  if (closingQuoteIndex === -1) {
    throw new BadRequestException(`${fieldName}.term contains an unterminated quoted literal`);
  }

  const lexicalToken = term.slice(0, closingQuoteIndex + 1);
  const lexicalForm = parseQuotedLexicalForm(lexicalToken, fieldName);
  const remainder = term.slice(closingQuoteIndex + 1).trim();

  if (remainder.length === 0) {
    return literalInput(literalDatatypeOfPrefixed('xsd:string')!, lexicalForm, `${fieldName}.term`);
  }

  if (remainder.startsWith('^^')) {
    return parseExplicitDatatypeLiteral(remainder.slice(2).trim(), lexicalForm, fieldName);
  }

  if (remainder.startsWith('@')) {
    return parseLanguageTaggedLiteral(lexicalForm, remainder.slice(1), fieldName);
  }

  throw new BadRequestException(`${fieldName}.term has unsupported Turtle literal syntax`);
}

/**
 * A language-tagged literal (`rdf:langString`), stored in `dtLangString` with its language. Like
 * every literal it can only be the object of a triple, which `TripleService` enforces for every
 * write (ADR 0009).
 */
function parseLanguageTaggedLiteral(
  lexicalForm: string,
  tag: string,
  fieldName: 'subject' | 'predicate' | 'object',
): TripleValueInput {
  const language = typeof tag === 'string' ? normalizeLanguageTag(tag) : undefined;

  if (language === undefined) {
    throw new BadRequestException(
      `${fieldName} language ${JSON.stringify(tag)} is not a well-formed BCP 47 language tag`,
    );
  }

  return {
    type: 'langString',
    value: lexicalForm,
    rdfTermType: 'literal',
    rdfDatatype: 'rdf:langString',
    language,
  };
}

function parseExplicitDatatypeLiteral(
  datatypeToken: string,
  lexicalForm: string,
  fieldName: 'subject' | 'predicate' | 'object',
): TripleValueInput {
  const datatype = literalDatatypeOfPrefixed(normalizeRdfDatatype(datatypeToken));

  if (datatype === undefined) {
    throw new BadRequestException(
      `${fieldName} has datatype rdf:langString without a language; use a term such as "text"@en or the language field`,
    );
  }

  return literalInput(datatype, lexicalForm, `${fieldName}.value`);
}

/**
 * The legacy `{type, value}` form, and a filter of `GET /triples` (`objectType`, `objectValue`):
 * an IRI for `uri`, otherwise a literal of the datatype that `type` names.
 */
export function parseLegacyComponent(
  type: TripleRawDatatype,
  value: LiteralValue,
  fieldName: string,
): TripleValueInput {
  if (type === 'uri') {
    return iriInput(value, fieldName);
  }
  const datatype = literalDatatypeOfLegacyName(type);
  // The DTO refuses another type already; a caller without the pipe gets a 400 as well.
  if (datatype === undefined) {
    throw new BadRequestException(`${fieldName} has the unknown type ${JSON.stringify(type)}`);
  }
  return literalInput(datatype, value, fieldName);
}

/** A literal of `datatype`, parsed by its row of the registry, as every input style does (#140). */
function literalInput(
  datatype: LiteralRow,
  value: LiteralValue,
  fieldName: string,
): TripleValueInput {
  return {
    type: datatype.storedAs,
    value: parseLiteralValue(datatype, value, fieldName),
    rdfTermType: 'literal',
    rdfDatatype: datatype.prefixed,
  };
}

function iriInput(value: LiteralValue, fieldName: string): TripleValueInput {
  return { type: 'uri', value: IRI_TERMS.parse(value, fieldName), rdfTermType: 'iri' };
}

function parseQuotedLexicalForm(token: string, fieldName: string): string {
  let lexicalForm: string;
  try {
    lexicalForm = JSON.parse(token) as string;
  } catch {
    throw new BadRequestException(`${fieldName}.term contains an invalid quoted lexical form`);
  }
  assertStorableText(lexicalForm, `${fieldName}.term`);
  return lexicalForm;
}

function findClosingQuoteIndex(value: string): number {
  let escaped = false;

  for (let index = 1; index < value.length; index += 1) {
    const character = value[index];

    if (character === '"' && !escaped) {
      return index;
    }

    escaped = character === '\\' && !escaped;

    if (character !== '\\') {
      escaped = false;
    }
  }

  return -1;
}

// A high surrogate without a low one after it, or a low surrogate without a high one before it.
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

/**
 * Text that PostgreSQL stores as sent, or a 400 that names the field. Its text types cannot hold
 * U+0000 (SQLSTATE 22021), and the driver encodes a lone surrogate, which is not well-formed
 * Unicode, as U+FFFD, so HD would store another string than the one it validated (#176).
 */
export function assertStorableText(value: unknown, fieldName: string): void {
  if (typeof value !== 'string') {
    return;
  }
  if (value.includes('\u0000')) {
    throw new BadRequestException(`${fieldName} must not contain U+0000`);
  }
  if (LONE_SURROGATE.test(value)) {
    throw new BadRequestException(
      `${fieldName} must be well-formed Unicode: it contains a lone surrogate`,
    );
  }
}
