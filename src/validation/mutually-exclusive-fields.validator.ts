import {
  registerDecorator,
  type ValidationArguments,
  type ValidationOptions,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
} from 'class-validator';

@ValidatorConstraint({ name: 'MutuallyExclusiveFields', async: false })
class MutuallyExclusiveFieldsConstraint implements ValidatorConstraintInterface {
  validate(_: unknown, validationArguments: ValidationArguments): boolean {
    const [leftField, rightField] = validationArguments.constraints as [string, string];
    const object = validationArguments.object as Record<string, unknown>;

    return object[leftField] === undefined || object[rightField] === undefined;
  }
}

export function AreFieldsMutuallyExclusive(
  leftField: string,
  rightField: string,
  validationOptions?: ValidationOptions,
): PropertyDecorator {
  return (target: object, propertyName: string | symbol) => {
    registerDecorator({
      target: target.constructor,
      propertyName: String(propertyName),
      ...(validationOptions ? { options: validationOptions } : {}),
      constraints: [leftField, rightField],
      validator: MutuallyExclusiveFieldsConstraint,
    });
  };
}
