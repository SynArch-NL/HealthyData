import {
  registerDecorator,
  type ValidationArguments,
  type ValidationOptions,
} from 'class-validator';

/** The largest value of PostgreSQL's `bigint`, the type of every OneDB id. */
export const DATABASE_ID_MAX = 9223372036854775807n;

/** A positive database id: digits without a leading zero, within PostgreSQL's `bigint`. */
export function isDatabaseId(value: unknown): value is string {
  return (
    typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= DATABASE_ID_MAX
  );
}

/** The answer to a value that is not a {@link isDatabaseId}, by the name of its field. */
export const databaseIdMessage = (name: string): string =>
  `${name} must be a positive database id, at most ${DATABASE_ID_MAX}`;

/**
 * A query id, cursor or delete id that PostgreSQL accepts as a `bigint`: anything else answers 400
 * here, not a SQLSTATE 22P02 or 22003 from the database. With `{ each: true }` for an array.
 */
export function IsDatabaseId(validationOptions?: ValidationOptions): PropertyDecorator {
  return (target: object, propertyName: string | symbol) => {
    registerDecorator({
      name: 'isDatabaseId',
      target: target.constructor,
      propertyName: String(propertyName),
      options: {
        message: (args: ValidationArguments) => databaseIdMessage(args.property),
        ...validationOptions,
      },
      validator: { validate: (value: unknown) => isDatabaseId(value) },
    });
  };
}

/** A JSON scalar: a string, a finite number or a boolean. */
export function IsScalar(validationOptions?: ValidationOptions): PropertyDecorator {
  return (target: object, propertyName: string | symbol) => {
    registerDecorator({
      name: 'isScalar',
      target: target.constructor,
      propertyName: String(propertyName),
      options: {
        message: (args: ValidationArguments) =>
          `${args.property} must be a string, a number or a boolean`,
        ...validationOptions,
      },
      validator: {
        validate: (value: unknown) =>
          typeof value === 'string' ||
          typeof value === 'boolean' ||
          (typeof value === 'number' && Number.isFinite(value)),
      },
    });
  };
}
