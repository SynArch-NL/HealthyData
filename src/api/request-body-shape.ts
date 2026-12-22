import { defaultMetadataStorage } from 'class-transformer/cjs/storage';
import { getMetadataStorage, ValidationTypes } from 'class-validator';

/**
 * A field of a DTO class that holds a nested DTO, `@ValidateNested()` with the class of its
 * `@Type()`, or with `each` an array of them.
 */
export interface NestedField {
  property: string;
  each: boolean;
  dto: Function;
}

const NESTED_FIELDS = new Map<Function, readonly NestedField[]>();

/**
 * The nested fields of a DTO class, from class-validator's rules and class-transformer's `@Type()`,
 * read once per class. A nested field without `@Type()` is left out; the test of the DTOs,
 * tests/dto-validation-metadata.spec.ts, refuses one.
 */
export function nestedFields(dto: Function): readonly NestedField[] {
  let fields = NESTED_FIELDS.get(dto);
  if (fields === undefined) {
    const found = new Map<string, NestedField>();
    for (const rule of getMetadataStorage().getTargetValidationMetadatas(dto, '', false, false)) {
      const property = rule.propertyName;
      if (rule.type !== ValidationTypes.NESTED_VALIDATION || found.has(property)) continue;
      const nested = defaultMetadataStorage.findTypeMetadata(dto, property)?.typeFunction();
      if (nested === undefined) continue;
      found.set(property, { property, each: rule.each === true, dto: nested });
    }
    fields = [...found.values()];
    NESTED_FIELDS.set(dto, fields);
  }
  return fields;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The refusal of the first array in a body where its DTO declares an object, or undefined when it
 * has none: the value of a nested field without `each`, or an element of a nested field with
 * `each`. The ValidationPipe refuses such an array too; this checks it before the body is
 * validated (#251). The message names the array by its path, as the ValidationPipe names a field:
 * `items.0.subject must be an object`, which is the message of the field's `@IsObject()`, and
 * `patterns.0.objects.2 must be an object` for an element.
 *
 * The body is as sent, not yet validated: the walk follows only the nested fields that the DTOs
 * declare, and leaves a value of another type to the ValidationPipe. It reads the elements of their
 * arrays, which `RequestMaximaPipe` has counted against their maxima before.
 */
export function arrayWhereObjectDeclared(
  body: unknown,
  dto: Function,
  path = '',
): string | undefined {
  if (!isObject(body)) return undefined;
  for (const { property, each, dto: nested } of nestedFields(dto)) {
    const value = body[property];
    if (!each) {
      if (Array.isArray(value)) return `${path}${property} must be an object`;
      const found = arrayWhereObjectDeclared(value, nested, `${path}${property}.`);
      if (found !== undefined) return found;
    } else if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index += 1) {
        const element: unknown = value[index];
        if (Array.isArray(element)) return `${path}${property}.${index} must be an object`;
        const found = arrayWhereObjectDeclared(element, nested, `${path}${property}.${index}.`);
        if (found !== undefined) return found;
      }
    }
  }
  return undefined;
}
