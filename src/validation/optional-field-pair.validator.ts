import {
  registerDecorator,
  type ValidationArguments,
  type ValidationOptions,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
} from 'class-validator';

@ValidatorConstraint({ name: 'OptionalFieldPairComplete', async: false })
class OptionalFieldPairCompleteConstraint implements ValidatorConstraintInterface {
  validate(_: unknown, validationArguments: ValidationArguments): boolean {
    const [leftField, rightField] = validationArguments.constraints as [string, string];
    const object = validationArguments.object as Record<string, unknown>;
    const hasLeftValue = object[leftField] !== undefined;
    const hasRightValue = object[rightField] !== undefined;

    return hasLeftValue === hasRightValue;
  }
}

export function IsOptionalFieldPairComplete(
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
      validator: OptionalFieldPairCompleteConstraint,
    });
  };
}
