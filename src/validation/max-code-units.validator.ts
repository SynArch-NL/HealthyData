import {
  registerDecorator,
  type ValidationArguments,
  type ValidationOptions,
} from 'class-validator';

/**
 * A string of at most `max` characters, counted as UTF-16 code units (`String.prototype.length`),
 * as HD's other maxima count them. A longer one answers 400 with the message of `@MaxLength`.
 */
export function MaxCodeUnits(
  max: number,
  validationOptions?: ValidationOptions,
): PropertyDecorator {
  return (target: object, propertyName: string | symbol) => {
    registerDecorator({
      name: 'maxCodeUnits',
      target: target.constructor,
      propertyName: String(propertyName),
      constraints: [max],
      options: {
        message: (args: ValidationArguments) =>
          `${args.property} must be shorter than or equal to ${max} characters`,
        ...validationOptions,
      },
      validator: { validate: (value: unknown) => typeof value === 'string' && value.length <= max },
    });
  };
}
