import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

/** A schema of the OpenAPI document, as far as {@link undeclaredFields} reads it. */
export interface DocumentSchema {
  $ref?: string;
  allOf?: DocumentSchema[];
  type?: string;
  enum?: unknown[];
  properties?: Record<string, DocumentSchema>;
  items?: DocumentSchema;
}

/**
 * The schemas of the OpenAPI document, built from the application's DTOs as `configureHttpApp`
 * builds the published document (`tests/auth/openapi-security.spec.ts` reads that one): an e2e
 * suite's application starts without the Swagger module.
 */
export function openApiSchemas(app: INestApplication): Record<string, DocumentSchema> {
  return (SwaggerModule.createDocument(app, new DocumentBuilder().build()).components?.schemas ??
    {}) as Record<string, DocumentSchema>;
}

/**
 * The paths of what a response carries past its schema in the document: a field that the schema
 * does not declare, an object where it declares no properties, an array where it declares none. It
 * follows the references and the items of arrays, so an empty list means that every field of the
 * response, nested ones included, is declared.
 */
export function undeclaredFields(
  schemas: Record<string, DocumentSchema>,
  schema: DocumentSchema | string,
  value: unknown,
  path = '',
): string[] {
  const resolved = resolve(schemas, typeof schema === 'string' ? { $ref: schema } : schema);
  if (Array.isArray(value)) {
    const items = resolved.type === 'array' ? resolved.items : undefined;
    if (!items) return [`${path} (an array)`];
    return value.flatMap((item, index) =>
      undeclaredFields(schemas, items, item, `${path}[${index}]`),
    );
  }
  if (typeof value !== 'object' || value === null) return [];
  const properties = resolved.properties;
  if (!properties) return [`${path} (an object)`];
  return Object.entries(value).flatMap(([key, field]) => {
    const property = properties[key];
    const fieldPath = path ? `${path}.${key}` : key;
    return property ? undeclaredFields(schemas, property, field, fieldPath) : [fieldPath];
  });
}

function resolve(schemas: Record<string, DocumentSchema>, schema: DocumentSchema): DocumentSchema {
  if (schema.$ref !== undefined) {
    const name = schema.$ref.replace('#/components/schemas/', '');
    const target = schemas[name];
    if (!target) throw new Error(`The document has no schema ${name}`);
    return resolve(schemas, target);
  }
  // A reference with a description of its own is written as allOf of that one reference.
  if (schema.allOf?.length === 1) return resolve(schemas, schema.allOf[0]!);
  return schema;
}
