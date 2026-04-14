import { InternalServerErrorException } from '@nestjs/common';

export function normalizeOneDbId(value: unknown, fieldName: string): string {
  if (typeof value === 'string' && value.length > 0) {
    return value;
  }

  if (typeof value === 'number' && Number.isInteger(value)) {
    return String(value);
  }

  if (typeof value === 'bigint') {
    return value.toString();
  }

  throw new InternalServerErrorException(`Unexpected ${fieldName} value returned from PostgreSQL`);
}

export function normalizeOneDbDataTypeId(value: unknown, fieldName: string): number {
  if (typeof value === 'number' && Number.isInteger(value)) {
    return value;
  }

  if (typeof value === 'bigint') {
    return Number(value);
  }

  if (typeof value === 'string' && value.length > 0) {
    const parsed = Number.parseInt(value, 10);

    if (Number.isInteger(parsed)) {
      return parsed;
    }
  }

  throw new InternalServerErrorException(`Unexpected ${fieldName} value returned from PostgreSQL`);
}
