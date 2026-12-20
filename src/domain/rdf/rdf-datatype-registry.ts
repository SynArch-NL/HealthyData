import { InvalidValueError } from '../invalid-value.error';

export const XSD_NAMESPACE = 'http://www.w3.org/2001/XMLSchema#';
export const RDF_NAMESPACE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
export const RDF_LANG_STRING_IRI = `${RDF_NAMESPACE}langString`;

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
  'rdf:langString',
] as const;

export type SupportedRdfLiteralDatatype = (typeof SUPPORTED_RDF_LITERAL_DATATYPES)[number];

export function normalizeRdfDatatype(datatypeToken: string): SupportedRdfLiteralDatatype {
  const normalizedToken = datatypeToken.trim();

  if (normalizedToken.length === 0) {
    throw new InvalidValueError('RDF literal datatypes must not be empty');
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
    case 'rdf:langString':
    case `<${RDF_LANG_STRING_IRI}>`:
      return 'rdf:langString';
    default:
      throw new InvalidValueError(
        `Unsupported RDF literal datatype ${normalizedToken}. Supported datatypes are ${SUPPORTED_RDF_LITERAL_DATATYPES.join(', ')}`,
      );
  }
}

export function rdfDatatypeToIri(datatype: SupportedRdfLiteralDatatype): string {
  return datatype === 'rdf:langString'
    ? RDF_LANG_STRING_IRI
    : `${XSD_NAMESPACE}${datatype.slice('xsd:'.length)}`;
}

export function rdfDatatypeIriToPrefixed(iri: string): SupportedRdfLiteralDatatype | undefined {
  if (iri === RDF_LANG_STRING_IRI) {
    return 'rdf:langString';
  }

  if (!iri.startsWith(XSD_NAMESPACE)) {
    return undefined;
  }

  const prefixed = `xsd:${iri.slice(XSD_NAMESPACE.length)}`;

  if (SUPPORTED_RDF_LITERAL_DATATYPES.includes(prefixed as SupportedRdfLiteralDatatype)) {
    return prefixed as SupportedRdfLiteralDatatype;
  }

  return undefined;
}
