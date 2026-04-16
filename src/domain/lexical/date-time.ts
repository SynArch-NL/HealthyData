import { BadRequestException } from '@nestjs/common';

const EXPLICIT_TIMEZONE_PATTERN = /(?:Z|[+\-]\d{2}:\d{2})$/i;
const DATE_TIME_LOOKALIKE_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+\-]\d{2}:\d{2})?$/;

export function normalizeAndValidateDateTimeLiteral(value: string, fieldName: string): string {
  const normalizedValue = value.trim();

  if (normalizedValue.length === 0) {
    throw new BadRequestException(`${fieldName} must not be empty`);
  }

  if (!EXPLICIT_TIMEZONE_PATTERN.test(normalizedValue)) {
    throw new BadRequestException(
      `${fieldName} must include an explicit timezone offset or Z so it can be normalized safely`,
    );
  }

  const parsedDate = new Date(normalizedValue);

  if (Number.isNaN(parsedDate.getTime())) {
    throw new BadRequestException(`${fieldName} must be a valid ISO 8601 date-time literal`);
  }

  return parsedDate.toISOString();
}

export function normalizeDateTimeForOneDbStorage(value: string, fieldName: string): string {
  return formatUtcTimestampWithoutTimezone(normalizeAndValidateDateTimeLiteral(value, fieldName));
}

export function looksLikeDateTimeLexicalForm(value: string): boolean {
  return DATE_TIME_LOOKALIKE_PATTERN.test(value);
}

function formatUtcTimestampWithoutTimezone(value: string): string {
  const parsedDate = new Date(value);
  const year = String(parsedDate.getUTCFullYear()).padStart(4, '0');
  const month = String(parsedDate.getUTCMonth() + 1).padStart(2, '0');
  const day = String(parsedDate.getUTCDate()).padStart(2, '0');
  const hours = String(parsedDate.getUTCHours()).padStart(2, '0');
  const minutes = String(parsedDate.getUTCMinutes()).padStart(2, '0');
  const seconds = String(parsedDate.getUTCSeconds()).padStart(2, '0');
  const milliseconds = String(parsedDate.getUTCMilliseconds()).padStart(3, '0');

  return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}.${milliseconds}`;
}
