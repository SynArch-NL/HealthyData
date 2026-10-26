import { BadRequestException } from '@nestjs/common';

import { normalizeRdfDatatype } from '../../domain/rdf/rdf-datatype-registry';
import { defaultRdfSemanticsForDatatype } from '../../domain/rdf/rdf-term-semantics';
import type { RdfTermType, TripleRawDatatype, TripleValueInput } from '../../infrastructure/onedb-triples/triple.types';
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
}

export function parseTripleBodyComponent(
  component: TripleBodyComponentInput,
  fieldName: 'subject' | 'predicate' | 'object',
): TripleValueInput {
  if (component.term !== undefined) {
    if (
      component.type !== undefined ||
      component.value !== undefined ||
      component.termType !== undefined ||
      component.datatype !== undefined
    ) {
      throw new BadRequestException(
        `${fieldName} term cannot be combined with legacy type/value or structured RDF literal fields`,
      );
    }

    return parseTurtleLikeTerm(component.term, fieldName);
  }

  if (component.termType !== undefined || component.datatype !== undefined) {
    if (component.type !== undefined) {
      throw new BadRequestException(`${fieldName} cannot combine legacy type with RDF termType/datatype input`);
    }

    return parseStructuredRdfInput(component, fieldName);
  }

  if (component.type !== undefined || component.value !== undefined) {
    if (component.type === undefined || component.value === undefined) {
      throw new BadRequestException(`${fieldName} must provide both type and value in the legacy request form`);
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
    throw new BadRequestException(`${fieldName} must provide termType when datatype is used`);
  }

  if (component.value === undefined) {
    throw new BadRequestException(`${fieldName} must provide value together with termType`);
  }

  if (component.termType === 'iri') {
    if (component.datatype !== undefined) {
      throw new BadRequestException(`${fieldName} datatype is only allowed for literal RDF terms`);
    }

    return {
      type: 'uri',
      value: parsePrimitiveValue('uri', component.value, `${fieldName}.value`, 'body'),
      rdfTermType: 'iri',
    };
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

function parseTurtleLikeTerm(term: string, fieldName: 'subject' | 'predicate' | 'object'): TripleValueInput {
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

  throw new BadRequestException(`${fieldName}.term must be a supported Turtle-like IRI or literal token`);
}

function parseQuotedLiteralTerm(term: string, fieldName: 'subject' | 'predicate' | 'object'): TripleValueInput {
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
    throw new BadRequestException(
      `${fieldName}.term uses an RDF language-tagged literal, which is not supported by the current OneDB schema`,
    );
  }

  throw new BadRequestException(`${fieldName}.term has unsupported Turtle literal syntax`);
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
      return { type: 'string', value: lexicalForm, rdfTermType: 'literal', rdfDatatype: 'xsd:string' };
    case 'xsd:boolean':
      return {
        type: 'boolean',
        value: parseBooleanLexicalForm(lexicalForm, fieldName),
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:boolean',
      };
    case 'xsd:short':
      return { type: 'short', value: parsePrimitiveValue('short', lexicalForm, valueFieldName, 'body'), rdfTermType: 'literal', rdfDatatype: 'xsd:short' };
    case 'xsd:int':
      return { type: 'int', value: parsePrimitiveValue('int', lexicalForm, valueFieldName, 'body'), rdfTermType: 'literal', rdfDatatype: 'xsd:int' };
    case 'xsd:long':
      return { type: 'long', value: parsePrimitiveValue('long', lexicalForm, valueFieldName, 'body'), rdfTermType: 'literal', rdfDatatype: 'xsd:long' };
    case 'xsd:integer':
      return { type: 'integer', value: parsePrimitiveValue('integer', lexicalForm, valueFieldName, 'body'), rdfTermType: 'literal', rdfDatatype: 'xsd:integer' };
    case 'xsd:decimal':
      return { type: 'decimal', value: parsePrimitiveValue('decimal', lexicalForm, valueFieldName, 'body'), rdfTermType: 'literal', rdfDatatype: 'xsd:decimal' };
    case 'xsd:double':
      return { type: 'double', value: parsePrimitiveValue('double', lexicalForm, valueFieldName, 'body'), rdfTermType: 'literal', rdfDatatype: 'xsd:double' };
    case 'xsd:float':
      return { type: 'float', value: parsePrimitiveValue('float', lexicalForm, valueFieldName, 'body'), rdfTermType: 'literal', rdfDatatype: 'xsd:float' };
    case 'xsd:date':
      return { type: 'date', value: parsePrimitiveValue('date', lexicalForm, valueFieldName, 'body'), rdfTermType: 'literal', rdfDatatype: 'xsd:date' };
    case 'xsd:time':
      return { type: 'time', value: parsePrimitiveValue('time', lexicalForm, valueFieldName, 'body'), rdfTermType: 'literal', rdfDatatype: 'xsd:time' };
    case 'xsd:anyURI':
      // A literal, not an IRI: it is stored as a typed literal, apart from the IRIs.
      return { type: 'typedLiteral', value: parsePrimitiveValue('uri', lexicalForm, valueFieldName, 'body'), rdfTermType: 'literal', rdfDatatype: 'xsd:anyURI' };
    case 'xsd:dateTime':
      return { type: 'dateTime', value: parsePrimitiveValue('dateTime', lexicalForm, valueFieldName, 'body'), rdfTermType: 'literal', rdfDatatype: 'xsd:dateTime' };
    case 'xsd:hexBinary':
      return { type: 'hexBinary', value: parsePrimitiveValue('hexBinary', lexicalForm, valueFieldName, 'body'), rdfTermType: 'literal', rdfDatatype: 'xsd:hexBinary' };
  }
}

function parseQuotedLexicalForm(token: string, fieldName: string): string {
  try {
    return JSON.parse(token) as string;
  } catch {
    throw new BadRequestException(`${fieldName}.term contains an invalid quoted lexical form`);
  }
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
