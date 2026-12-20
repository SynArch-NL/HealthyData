import { RDF_NAMESPACE, XSD_NAMESPACE } from '../../domain/rdf/rdf-namespaces';

/**
 * The IRIs of the validation, for the typed code and the validation worker alike. The SHACL
 * namespace is declared here, the RDF and XSD namespaces with the datatypes
 * (`src/domain/rdf/rdf-namespaces.ts`); the other modules take them from here.
 */
export const SHACL_NAMESPACE = 'http://www.w3.org/ns/shacl#';
export { RDF_NAMESPACE, XSD_NAMESPACE };

export const RDF_TYPE = `${RDF_NAMESPACE}type`;
export const RDF_FIRST = `${RDF_NAMESPACE}first`;
export const RDF_REST = `${RDF_NAMESPACE}rest`;
export const RDF_NIL = `${RDF_NAMESPACE}nil`;
export const RDFS_SUBCLASS_OF = 'http://www.w3.org/2000/01/rdf-schema#subClassOf';
export const OWL_IMPORTS = 'http://www.w3.org/2002/07/owl#imports';
export const XSD_STRING = `${XSD_NAMESPACE}string`;
export const XSD_INTEGER = `${XSD_NAMESPACE}integer`;
export const XSD_BOOLEAN = `${XSD_NAMESPACE}boolean`;

export const SH_NODE_SHAPE_URI = `${SHACL_NAMESPACE}NodeShape`;
export const SH_PROPERTY_SHAPE_URI = `${SHACL_NAMESPACE}PropertyShape`;
export const SH_TARGET_CLASS_PREDICATE_URI = `${SHACL_NAMESPACE}targetClass`;
export const SH_PROPERTY_PREDICATE_URI = `${SHACL_NAMESPACE}property`;
export const SH_PATH_PREDICATE_URI = `${SHACL_NAMESPACE}path`;
export const SH_CLASS_PREDICATE_URI = `${SHACL_NAMESPACE}class`;
export const SH_DATATYPE_PREDICATE_URI = `${SHACL_NAMESPACE}datatype`;
export const SH_NODE_KIND_PREDICATE_URI = `${SHACL_NAMESPACE}nodeKind`;
export const SH_IN_PREDICATE_URI = `${SHACL_NAMESPACE}in`;
export const SH_MIN_COUNT_PREDICATE_URI = `${SHACL_NAMESPACE}minCount`;
export const SH_MAX_COUNT_PREDICATE_URI = `${SHACL_NAMESPACE}maxCount`;
