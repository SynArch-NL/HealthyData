import { BadRequestException } from '@nestjs/common';

import { normalizeRdfDatatype } from '../../domain/rdf/rdf-datatype-registry';
import { normalizeLanguageTag } from '../../domain/rdf/rdf-language-tag';
import { defaultRdfSemanticsForDatatype } from '../../domain/rdf/rdf-term-semantics';
import type {
  RdfTermType,
  TripleRawDatatype,
  TripleValueInput,
} from '../../infrastructure/onedb-triples/triple.types';
import {
  looksLikeAbsoluteUri,
  looksLikeBooleanToken,
  looksLikeDateLexicalForm,
  looksLikeDateTimeLexicalForm,
  looksLikeDecimalToken,
  looksLikeIntegerToken,
  looksLikeTimeLexicalForm,
  parseBooleanLexicalForm,
  parsePrimitiveValue,
} from './triple-rdf-lexical-parsers';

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

    return {
      type: component.type,
      value: parsePrimitiveValue(component.type, component.value, fieldName, 'body'),
      ...defaultRdfSemanticsForDatatype(component.type),
    };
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

    return {
      type: 'uri',
      value: parsePrimitiveValue('uri', component.value, `${fieldName}.value`, 'body'),
      rdfTermType: 'iri',
    };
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

function inferLiteralFromJsonValue(
  rawValue: boolean | number | string,
  fieldName: 'subject' | 'predicate' | 'object',
): TripleValueInput {
  if (typeof rawValue === 'boolean') {
    return {
      type: 'boolean',
      value: rawValue,
      rdfTermType: 'literal',
      rdfDatatype: 'xsd:boolean',
    };
  }

  if (typeof rawValue === 'number') {
    if (!Number.isFinite(rawValue)) {
      throw new BadRequestException(`${fieldName}.value must be a finite JSON number`);
    }

    if (!Number.isInteger(rawValue)) {
      throw new BadRequestException(
        `${fieldName}.value looks like a non-integer numeric literal; use an explicit RDF datatype such as xsd:decimal, xsd:float or xsd:double to make it explicit`,
      );
    }

    return {
      type: 'integer',
      value: rawValue,
      rdfTermType: 'literal',
      rdfDatatype: 'xsd:integer',
    };
  }

  const normalized = rawValue.trim();

  if (looksLikeBooleanToken(normalized)) {
    throw new BadRequestException(
      `${fieldName}.value looks like a boolean literal; use term "true"/"false", datatype "xsd:boolean", or legacy type "boolean" to make it explicit`,
    );
  }

  if (looksLikeIntegerToken(normalized)) {
    throw new BadRequestException(
      `${fieldName}.value looks like an integer literal; use term "2", datatype "xsd:integer", or legacy type "integer" to make it explicit`,
    );
  }

  if (looksLikeDecimalToken(normalized)) {
    throw new BadRequestException(
      `${fieldName}.value looks like a decimal literal; use an explicit RDF datatype such as xsd:decimal or an explicit string datatype`,
    );
  }

  if (looksLikeDateTimeLexicalForm(normalized)) {
    throw new BadRequestException(
      `${fieldName}.value looks like a dateTime literal; use term "\"2026-04-15T13:45:00Z\"^^xsd:dateTime" or datatype "xsd:dateTime" to make it explicit`,
    );
  }

  if (looksLikeDateLexicalForm(normalized)) {
    throw new BadRequestException(
      `${fieldName}.value looks like a date literal; use term '"2026-04-15"^^xsd:date' or datatype "xsd:date" to make it explicit`,
    );
  }

  if (looksLikeTimeLexicalForm(normalized)) {
    throw new BadRequestException(
      `${fieldName}.value looks like a time literal; use term '"13:45:00"^^xsd:time' or datatype "xsd:time" to make it explicit`,
    );
  }

  if (looksLikeAbsoluteUri(normalized)) {
    throw new BadRequestException(
      `${fieldName}.value looks like an IRI/URI literal; use term "<...>", datatype "xsd:anyURI", or legacy type "uri" to make it explicit`,
    );
  }

  return {
    type: 'string',
    value: rawValue,
    rdfTermType: 'literal',
    rdfDatatype: 'xsd:string',
  };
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
    return {
      type: 'uri',
      value: parsePrimitiveValue('uri', normalizedTerm.slice(1, -1), `${fieldName}.term`, 'body'),
      rdfTermType: 'iri',
    };
  }

  if (normalizedTerm.startsWith('"')) {
    return parseQuotedLiteralTerm(normalizedTerm, fieldName);
  }

  if (normalizedTerm === 'true' || normalizedTerm === 'false') {
    return {
      type: 'boolean',
      value: normalizedTerm === 'true',
      rdfTermType: 'literal',
      rdfDatatype: 'xsd:boolean',
    };
  }

  if (looksLikeIntegerToken(normalizedTerm)) {
    return {
      type: 'integer',
      value: parsePrimitiveValue('integer', normalizedTerm, `${fieldName}.term`, 'body'),
      rdfTermType: 'literal',
      rdfDatatype: 'xsd:integer',
    };
  }

  if (looksLikeDecimalToken(normalizedTerm)) {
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
    return {
      type: 'string',
      value: lexicalForm,
      rdfTermType: 'literal',
      rdfDatatype: 'xsd:string',
    };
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
 * A language-tagged literal (`rdf:langString`), stored in `dtLangString` with its language. RDF
 * allows literals only as the object of a triple, so the subject and predicate refuse it.
 */
function parseLanguageTaggedLiteral(
  lexicalForm: string,
  tag: string,
  fieldName: 'subject' | 'predicate' | 'object',
): TripleValueInput {
  if (fieldName !== 'object') {
    throw new BadRequestException(
      `${fieldName} cannot be a language-tagged literal; only an object can`,
    );
  }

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
  const datatype = normalizeRdfDatatype(datatypeToken);
  const valueFieldName = `${fieldName}.value`;

  switch (datatype) {
    case 'xsd:string':
      return {
        type: 'string',
        value: lexicalForm,
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:string',
      };
    case 'xsd:boolean':
      return {
        type: 'boolean',
        value: parseBooleanLexicalForm(lexicalForm, fieldName),
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:boolean',
      };
    case 'xsd:short':
      return {
        type: 'short',
        value: parsePrimitiveValue('short', lexicalForm, valueFieldName, 'body'),
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:short',
      };
    case 'xsd:int':
      return {
        type: 'int',
        value: parsePrimitiveValue('int', lexicalForm, valueFieldName, 'body'),
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:int',
      };
    case 'xsd:long':
      return {
        type: 'long',
        value: parsePrimitiveValue('long', lexicalForm, valueFieldName, 'body'),
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:long',
      };
    case 'xsd:integer':
      return {
        type: 'integer',
        value: parsePrimitiveValue('integer', lexicalForm, valueFieldName, 'body'),
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:integer',
      };
    case 'xsd:decimal':
      return {
        type: 'decimal',
        value: parsePrimitiveValue('decimal', lexicalForm, valueFieldName, 'body'),
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:decimal',
      };
    case 'xsd:double':
      return {
        type: 'double',
        value: parsePrimitiveValue('double', lexicalForm, valueFieldName, 'body'),
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:double',
      };
    case 'xsd:float':
      return {
        type: 'float',
        value: parsePrimitiveValue('float', lexicalForm, valueFieldName, 'body'),
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:float',
      };
    case 'xsd:date':
      return {
        type: 'date',
        value: parsePrimitiveValue('date', lexicalForm, valueFieldName, 'body'),
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:date',
      };
    case 'xsd:time':
      return {
        type: 'time',
        value: parsePrimitiveValue('time', lexicalForm, valueFieldName, 'body'),
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:time',
      };
    case 'xsd:anyURI':
      // A literal, not an IRI: it is stored as a typed literal, apart from the IRIs.
      return {
        type: 'typedLiteral',
        value: parsePrimitiveValue('uri', lexicalForm, valueFieldName, 'body'),
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:anyURI',
      };
    case 'xsd:dateTime':
      return {
        type: 'dateTime',
        value: parsePrimitiveValue('dateTime', lexicalForm, valueFieldName, 'body'),
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:dateTime',
      };
    case 'xsd:hexBinary':
      return {
        type: 'hexBinary',
        value: parsePrimitiveValue('hexBinary', lexicalForm, valueFieldName, 'body'),
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:hexBinary',
      };
    case 'rdf:langString':
      throw new BadRequestException(
        `${fieldName} has datatype rdf:langString without a language; use a term such as "text"@en or the language field`,
      );
  }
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
