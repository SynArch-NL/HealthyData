import { BadRequestException } from '@nestjs/common';

import {
  RDF_TERM_TYPES,
  type RdfTermType,
  type TripleRawDatatype,
  type TripleValueInput,
} from '../../infrastructure/onedb-triples/triple.types';

export { RDF_TERM_TYPES };
export type { RdfTermType };

const XSD_NAMESPACE = 'http://www.w3.org/2001/XMLSchema#';
const RDF_NAMESPACE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const SHORT_MIN = -32768n;
const SHORT_MAX = 32767n;
const INT_MIN = -2147483648n;
const INT_MAX = 2147483647n;
const LONG_MIN = -9223372036854775808n;
const LONG_MAX = 9223372036854775807n;

export const SUPPORTED_RDF_LITERAL_DATATYPES = [
  'xsd:string',
  'xsd:boolean',
  'xsd:short',
  'xsd:int',
  'xsd:long',
  'xsd:integer',
  'xsd:decimal',
  'xsd:double',
  'xsd:float',
  'xsd:date',
  'xsd:time',
  'xsd:anyURI',
  'xsd:dateTime',
  'xsd:hexBinary',
] as const;

export type SupportedRdfLiteralDatatype = (typeof SUPPORTED_RDF_LITERAL_DATATYPES)[number];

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

    const parsedValue = parsePrimitiveValue(component.type, component.value, fieldName, 'body');

    return {
      type: component.type,
      value: parsedValue,
      ...defaultRdfSemanticsForDatatype(component.type),
    };
  }

  throw new BadRequestException(
    `${fieldName} must provide either legacy type/value, a Turtle-like term, or structured RDF term input`,
  );
}

export function parsePrimitiveValue(
  type: TripleRawDatatype,
  rawValue: boolean | number | string,
  fieldName: string,
  source: 'body' | 'query',
): boolean | number | bigint | string {
  switch (type) {
    case 'boolean':
      return parseBooleanValue(rawValue, fieldName);
    case 'short':
      return parseShortValue(rawValue, fieldName);
    case 'int':
      return parseIntValue(rawValue, fieldName);
    case 'long':
      return parseLongValue(rawValue, fieldName);
    case 'integer':
      return parseIntegerValue(rawValue, fieldName, source);
    case 'decimal':
    case 'numeric':
      return parseDecimalValue(rawValue, fieldName);
    case 'double':
      return parseDoubleValue(rawValue, fieldName);
    case 'float':
      return parseFloatValue(rawValue, fieldName);
    case 'date':
      return parseDateValue(rawValue, fieldName);
    case 'time':
      return parseTimeValue(rawValue, fieldName);
    case 'dateTime':
      return parseDateTimeValue(rawValue, fieldName);
    case 'hexBinary':
      return parseHexBinaryValue(rawValue, fieldName);
    case 'string':
    case 'uri':
      if (typeof rawValue !== 'string') {
        throw new BadRequestException(`${fieldName} must be a string for datatype ${type}`);
      }

      return rawValue;
  }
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
      value: parseIntegerValue(normalizedTerm, `${fieldName}.term`, 'body'),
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
        value: parseShortValue(lexicalForm, `${fieldName}.value`),
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:short',
      };
    case 'xsd:int':
      return {
        type: 'int',
        value: parseIntValue(lexicalForm, `${fieldName}.value`),
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:int',
      };
    case 'xsd:long':
      return {
        type: 'long',
        value: parseLongValue(lexicalForm, `${fieldName}.value`),
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:long',
      };
    case 'xsd:integer':
      return {
        type: 'integer',
        value: parseIntegerValue(lexicalForm, `${fieldName}.value`, 'body'),
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:integer',
      };
    case 'xsd:decimal':
      return {
        type: 'decimal',
        value: parseDecimalValue(lexicalForm, `${fieldName}.value`),
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:decimal',
      };
    case 'xsd:double':
      return {
        type: 'double',
        value: parseDoubleValue(lexicalForm, `${fieldName}.value`),
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:double',
      };
    case 'xsd:float':
      return {
        type: 'float',
        value: parseFloatValue(lexicalForm, `${fieldName}.value`),
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:float',
      };
    case 'xsd:date':
      return {
        type: 'date',
        value: parseDateValue(lexicalForm, `${fieldName}.value`),
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:date',
      };
    case 'xsd:time':
      return {
        type: 'time',
        value: parseTimeValue(lexicalForm, `${fieldName}.value`),
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:time',
      };
    case 'xsd:anyURI':
      return {
        type: 'uri',
        value: parsePrimitiveValue('uri', lexicalForm, `${fieldName}.value`, 'body'),
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:anyURI',
      };
    case 'xsd:dateTime':
      return {
        type: 'dateTime',
        value: parseDateTimeValue(lexicalForm, `${fieldName}.value`),
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:dateTime',
      };
    case 'xsd:hexBinary':
      return {
        type: 'hexBinary',
        value: parseHexBinaryValue(lexicalForm, `${fieldName}.value`),
        rdfTermType: 'literal',
        rdfDatatype: 'xsd:hexBinary',
      };
  }
}

function normalizeRdfDatatype(datatypeToken: string): SupportedRdfLiteralDatatype {
  const normalizedToken = datatypeToken.trim();

  if (normalizedToken.length === 0) {
    throw new BadRequestException('RDF literal datatypes must not be empty');
  }

  if (normalizedToken === 'rdf:langString' || normalizedToken === `<${RDF_NAMESPACE}langString>`) {
    throw new BadRequestException('rdf:langString literals are not supported by the current OneDB schema');
  }

  switch (normalizedToken) {
    case 'xsd:string':
    case `<${XSD_NAMESPACE}string>`:
      return 'xsd:string';
    case 'xsd:boolean':
    case `<${XSD_NAMESPACE}boolean>`:
      return 'xsd:boolean';
    case 'xsd:short':
    case `<${XSD_NAMESPACE}short>`:
      return 'xsd:short';
    case 'xsd:int':
    case `<${XSD_NAMESPACE}int>`:
      return 'xsd:int';
    case 'xsd:long':
    case `<${XSD_NAMESPACE}long>`:
      return 'xsd:long';
    case 'xsd:integer':
    case `<${XSD_NAMESPACE}integer>`:
      return 'xsd:integer';
    case 'xsd:decimal':
    case `<${XSD_NAMESPACE}decimal>`:
      return 'xsd:decimal';
    case 'xsd:double':
    case `<${XSD_NAMESPACE}double>`:
      return 'xsd:double';
    case 'xsd:float':
    case `<${XSD_NAMESPACE}float>`:
      return 'xsd:float';
    case 'xsd:date':
    case `<${XSD_NAMESPACE}date>`:
      return 'xsd:date';
    case 'xsd:time':
    case `<${XSD_NAMESPACE}time>`:
      return 'xsd:time';
    case 'xsd:anyURI':
    case `<${XSD_NAMESPACE}anyURI>`:
      return 'xsd:anyURI';
    case 'xsd:dateTime':
    case `<${XSD_NAMESPACE}dateTime>`:
      return 'xsd:dateTime';
    case 'xsd:hexBinary':
    case `<${XSD_NAMESPACE}hexBinary>`:
      return 'xsd:hexBinary';
    default:
      throw new BadRequestException(
        `Unsupported RDF literal datatype ${normalizedToken}. Supported datatypes are ${SUPPORTED_RDF_LITERAL_DATATYPES.join(', ')}`,
      );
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

function parseBooleanValue(rawValue: boolean | number | string, fieldName: string): boolean {
  if (typeof rawValue === 'boolean') {
    return rawValue;
  }

  if (typeof rawValue === 'string') {
    const normalized = rawValue.trim().toLowerCase();

    if (normalized === 'true') {
      return true;
    }

    if (normalized === 'false') {
      return false;
    }
  }

  throw new BadRequestException(`${fieldName} must be a boolean-compatible value`);
}

function parseShortValue(rawValue: boolean | number | string, fieldName: string): number {
  return parseBoundedIntegerAsNumber(rawValue, fieldName, 'xsd:short', SHORT_MIN, SHORT_MAX);
}

function parseIntValue(rawValue: boolean | number | string, fieldName: string): number {
  return parseBoundedIntegerAsNumber(rawValue, fieldName, 'xsd:int', INT_MIN, INT_MAX);
}

function parseLongValue(rawValue: boolean | number | string, fieldName: string): string | number {
  const normalized = parseCanonicalIntegerString(rawValue, fieldName, 'xsd:long');
  const asBigInt = BigInt(normalized);

  if (asBigInt < LONG_MIN || asBigInt > LONG_MAX) {
    throw new BadRequestException(`${fieldName} must fit the xsd:long lexical range`);
  }

  const asNumber = Number(normalized);

  if (Number.isSafeInteger(asNumber)) {
    return asNumber;
  }

  return normalized;
}

function parseIntegerValue(
  rawValue: boolean | number | string,
  fieldName: string,
  source: 'body' | 'query',
): number | bigint | string {
  const normalized = parseCanonicalIntegerString(rawValue, fieldName, 'xsd:integer');
  const asNumber = Number(normalized);

  if (Number.isSafeInteger(asNumber)) {
    return asNumber;
  }

  if (source === 'query') {
    return normalized;
  }

  try {
    const asBigInt = BigInt(normalized);

    if (asBigInt >= LONG_MIN && asBigInt <= LONG_MAX) {
      return asBigInt;
    }
  } catch {
    // BigInt parsing already validated by parseCanonicalIntegerString; keep string fallback.
  }

  return normalized;
}

function parseCanonicalIntegerString(
  rawValue: boolean | number | string,
  fieldName: string,
  datatype: string,
): string {
  if (typeof rawValue === 'number') {
    if (!Number.isInteger(rawValue)) {
      throw new BadRequestException(`${fieldName} must be an integer number for datatype ${datatype}`);
    }

    if (!Number.isSafeInteger(rawValue)) {
      throw new BadRequestException(
        `${fieldName} must use a string lexical form for ${datatype} values outside the safe integer range`,
      );
    }

    return String(rawValue);
  }

  if (typeof rawValue !== 'string') {
    throw new BadRequestException(`${fieldName} must be an integer-compatible value`);
  }

  const normalized = rawValue.trim();

  if (!looksLikeIntegerToken(normalized)) {
    throw new BadRequestException(`${fieldName} must be a whole-number string`);
  }

  return BigInt(normalized).toString();
}

function parseBoundedIntegerAsNumber(
  rawValue: boolean | number | string,
  fieldName: string,
  datatype: string,
  min: bigint,
  max: bigint,
): number {
  const normalized = BigInt(parseCanonicalIntegerString(rawValue, fieldName, datatype));

  if (normalized < min || normalized > max) {
    throw new BadRequestException(`${fieldName} must fit the ${datatype} lexical range`);
  }

  return Number(normalized);
}

function parseDecimalValue(rawValue: boolean | number | string, fieldName: string): string | number {
  if (typeof rawValue === 'number') {
    if (!Number.isFinite(rawValue)) {
      throw new BadRequestException(`${fieldName} must be a finite number`);
    }

    return rawValue;
  }

  if (typeof rawValue !== 'string') {
    throw new BadRequestException(`${fieldName} must be a decimal-compatible value`);
  }

  const normalized = rawValue.trim();

  if (!/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(normalized)) {
    throw new BadRequestException(`${fieldName} must be a valid xsd:decimal lexical form`);
  }

  return normalized;
}

function parseDoubleValue(rawValue: boolean | number | string, fieldName: string): number {
  return parseFiniteNumberValue(rawValue, fieldName, 'double');
}

function parseFloatValue(rawValue: boolean | number | string, fieldName: string): number {
  return parseFiniteNumberValue(rawValue, fieldName, 'float');
}

function parseFiniteNumberValue(
  rawValue: boolean | number | string,
  fieldName: string,
  datatype: 'float' | 'double',
): number {
  if (typeof rawValue === 'number') {
    if (!Number.isFinite(rawValue)) {
      throw new BadRequestException(`${fieldName} must be a finite ${datatype} value`);
    }

    return rawValue;
  }

  if (typeof rawValue !== 'string') {
    throw new BadRequestException(`${fieldName} must be a ${datatype}-compatible value`);
  }

  const normalized = rawValue.trim();

  if (normalized.length === 0) {
    throw new BadRequestException(`${fieldName} must not be empty`);
  }

  const parsed = Number(normalized);

  if (!Number.isFinite(parsed)) {
    throw new BadRequestException(`${fieldName} must be a finite ${datatype} lexical form`);
  }

  return parsed;
}

function parseDateValue(rawValue: boolean | number | string, fieldName: string): string {
  if (typeof rawValue !== 'string') {
    throw new BadRequestException(`${fieldName} must be a string lexical form for datatype date`);
  }

  const normalizedValue = rawValue.trim();

  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalizedValue)) {
    throw new BadRequestException(`${fieldName} must use the lexical form YYYY-MM-DD`);
  }

  const [yearToken, monthToken, dayToken] = normalizedValue.split('-');
  const year = Number.parseInt(yearToken ?? '', 10);
  const month = Number.parseInt(monthToken ?? '', 10);
  const day = Number.parseInt(dayToken ?? '', 10);
  const parsedDate = new Date(Date.UTC(year, month - 1, day));

  if (
    Number.isNaN(parsedDate.getTime()) ||
    parsedDate.getUTCFullYear() !== year ||
    parsedDate.getUTCMonth() + 1 !== month ||
    parsedDate.getUTCDate() !== day
  ) {
    throw new BadRequestException(`${fieldName} must be a valid xsd:date lexical form`);
  }

  return normalizedValue;
}

function parseTimeValue(rawValue: boolean | number | string, fieldName: string): string {
  if (typeof rawValue !== 'string') {
    throw new BadRequestException(`${fieldName} must be a string lexical form for datatype time`);
  }

  const normalizedValue = rawValue.trim();

  if (!/^\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?$/.test(normalizedValue)) {
    throw new BadRequestException(`${fieldName} must use the lexical form HH:MM:SS or HH:MM:SS.ssssss`);
  }

  const [hoursToken, minutesToken, secondsToken] = normalizedValue.split(':');
  const hours = Number.parseInt(hoursToken ?? '', 10);
  const minutes = Number.parseInt(minutesToken ?? '', 10);
  const [secondsPart] = (secondsToken ?? '').split('.');
  const seconds = Number.parseInt(secondsPart ?? '', 10);

  if (hours > 23 || minutes > 59 || seconds > 59) {
    throw new BadRequestException(`${fieldName} must be a valid xsd:time lexical form`);
  }

  return normalizedValue;
}

function parseDateTimeValue(rawValue: boolean | number | string, fieldName: string): string {
  if (typeof rawValue !== 'string') {
    throw new BadRequestException(`${fieldName} must be a string lexical form for datatype dateTime`);
  }

  const normalizedValue = rawValue.trim();

  if (normalizedValue.length === 0) {
    throw new BadRequestException(`${fieldName} must not be empty`);
  }

  return normalizedValue;
}

function parseHexBinaryValue(rawValue: boolean | number | string, fieldName: string): string {
  if (typeof rawValue !== 'string') {
    throw new BadRequestException(`${fieldName} must be a string lexical form for datatype hexBinary`);
  }

  const normalizedValue = rawValue.trim();

  if (!/^(?:[0-9A-Fa-f]{2})*$/.test(normalizedValue)) {
    throw new BadRequestException(
      `${fieldName} must contain an even number of hexadecimal digits for datatype hexBinary`,
    );
  }

  return normalizedValue.toUpperCase();
}

function parseBooleanLexicalForm(value: string, fieldName: string): boolean {
  const normalizedValue = value.trim();

  if (normalizedValue === 'true' || normalizedValue === '1') {
    return true;
  }

  if (normalizedValue === 'false' || normalizedValue === '0') {
    return false;
  }

  throw new BadRequestException(`${fieldName}.value must be a valid xsd:boolean lexical form`);
}

export function defaultRdfSemanticsForDatatype(datatype: TripleRawDatatype): {
  rdfTermType: RdfTermType;
  rdfDatatype?: SupportedRdfLiteralDatatype;
} {
  switch (datatype) {
    case 'uri':
      return { rdfTermType: 'iri' };
    case 'boolean':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:boolean' };
    case 'short':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:short' };
    case 'int':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:int' };
    case 'long':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:long' };
    case 'integer':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:integer' };
    case 'decimal':
    case 'numeric':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:decimal' };
    case 'double':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:double' };
    case 'float':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:float' };
    case 'date':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:date' };
    case 'time':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:time' };
    case 'dateTime':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:dateTime' };
    case 'hexBinary':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:hexBinary' };
    case 'string':
      return { rdfTermType: 'literal', rdfDatatype: 'xsd:string' };
  }
}

export function rdfDatatypeToIri(datatype: SupportedRdfLiteralDatatype): string {
  return `${XSD_NAMESPACE}${datatype.slice('xsd:'.length)}`;
}

export function rdfDatatypeIriToPrefixed(iri: string): SupportedRdfLiteralDatatype | undefined {
  if (!iri.startsWith(XSD_NAMESPACE)) {
    return undefined;
  }

  const localName = iri.slice(XSD_NAMESPACE.length);
  const prefixed = `xsd:${localName}`;

  if (SUPPORTED_RDF_LITERAL_DATATYPES.includes(prefixed as SupportedRdfLiteralDatatype)) {
    return prefixed as SupportedRdfLiteralDatatype;
  }

  return undefined;
}

function looksLikeBooleanToken(value: string): boolean {
  return value === 'true' || value === 'false';
}

function looksLikeIntegerToken(value: string): boolean {
  return /^[+-]?\d+$/.test(value);
}

function looksLikeDecimalToken(value: string): boolean {
  return /^[+-]?(?:\d+\.\d+|\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(value) || /^[+-]?\d+[eE][+-]?\d+$/.test(value);
}

function looksLikeDateTimeLexicalForm(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+\-]\d{2}:\d{2})$/.test(value);
}

function looksLikeDateLexicalForm(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function looksLikeTimeLexicalForm(value: string): boolean {
  return /^\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?$/.test(value);
}

function looksLikeAbsoluteUri(value: string): boolean {
  try {
    const parsedUrl = new URL(value);

    return parsedUrl.protocol.length > 0;
  } catch {
    return false;
  }
}
