import { BadRequestException } from '@nestjs/common';

export function normalizeAndValidateAbsoluteUri(value: string, fieldName: string): string {
  const normalizedValue = value.trim();

  if (normalizedValue.length === 0) {
    throw new BadRequestException(`${fieldName} must not be empty`);
  }

  if (!looksLikeAbsoluteUri(normalizedValue)) {
    throw new BadRequestException(`${fieldName} must be a valid absolute URI`);
  }

  return normalizedValue;
}

export function looksLikeAbsoluteUri(value: string): boolean {
  try {
    const parsedUrl = new URL(value);

    return parsedUrl.protocol.length > 0;
  } catch {
    return false;
  }
}
