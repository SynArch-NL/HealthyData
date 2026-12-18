import { BadRequestException } from '@nestjs/common';

const DATE_TIME_LOOKALIKE_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+\-]\d{2}:\d{2})?$/;
/**
 * The lexical form of `xsd:dateTime` that HD accepts: a four-digit year and an explicit time zone.
 */
const DATE_TIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+\-]\d{2}:\d{2})$/;
/**
 * PostgreSQL's text form of a `timestamp without time zone`, with any year it holds: HD writes the
 * years 0001 to 9999, but older versions of HD wrote later years, and SQL outside the API can write
 * years BC.
 */
const STORED_TIMESTAMP_PATTERN =
  /^(\d{4,})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?( BC)?$/;
/** PostgreSQL's text form of a `date`. */
const STORED_DATE_PATTERN = /^(\d{4,})-(\d{2})-(\d{2})( BC)?$/;
/**
 * HD stores an `xsd:dateTime` to the millisecond: shacl-engine compares `xsd:dateTime` literals
 * through JavaScript's `Date`, which holds milliseconds, so a finer stored value could break a
 * shape that its validation passed. Further fraction digits are dropped.
 */
const STORED_FRACTION_DIGITS = 3;

/** Whether year, month and day name a day of the proleptic Gregorian calendar (years 1 to 9999). */
export function isCalendarDate(year: number, month: number, day: number): boolean {
  if (
    !Number.isInteger(year) ||
    year < 1 ||
    year > 9999 ||
    !Number.isInteger(month) ||
    month < 1 ||
    month > 12
  ) {
    return false;
  }
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!;

  return Number.isInteger(day) && day >= 1 && day <= days;
}

/**
 * Validates an `xsd:dateTime` against its lexical form, with a time zone (`Z` or `±hh:mm`) and a
 * year from 0001 to 9999, and returns the instant in UTC in its canonical form, to the millisecond:
 * `YYYY-MM-DDThh:mm:ss.fffZ`. `24:00:00` is the start of the next day, as XSD defines.
 */
export function normalizeAndValidateDateTimeLiteral(value: string, fieldName: string): string {
  const normalizedValue = value.trim();

  if (normalizedValue.length === 0) {
    throw new BadRequestException(`${fieldName} must not be empty`);
  }

  const match = DATE_TIME_PATTERN.exec(normalizedValue);

  if (!match) {
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(normalizedValue)) {
      throw new BadRequestException(
        `${fieldName} must include an explicit timezone offset or Z so it can be normalized safely`,
      );
    }
    throw new BadRequestException(
      `${fieldName} must be a valid ISO 8601 date-time literal (YYYY-MM-DDThh:mm:ss with Z or an offset)`,
    );
  }

  const [
    ,
    yearToken,
    monthToken,
    dayToken,
    hourToken,
    minuteToken,
    secondToken,
    fraction = '',
    zone,
  ] = match;
  const [year, month, day, hour, minute, second] = [
    yearToken,
    monthToken,
    dayToken,
    hourToken,
    minuteToken,
    secondToken,
  ].map(Number) as [number, number, number, number, number, number];

  const endOfDay = hour === 24 && minute === 0 && second === 0 && /^0*$/.test(fraction);
  if (!isCalendarDate(year, month, day) || (hour > 23 && !endOfDay) || minute > 59 || second > 59) {
    throw new BadRequestException(
      `${fieldName} must be a valid xsd:dateTime: a calendar date and a time of day`,
    );
  }

  let offsetMinutes = 0;
  if (zone !== 'Z') {
    const sign = zone!.startsWith('-') ? -1 : 1;
    const offsetHours = Number(zone!.slice(1, 3));
    const offsetRest = Number(zone!.slice(4, 6));
    if (offsetRest > 59 || offsetHours * 60 + offsetRest > 14 * 60) {
      throw new BadRequestException(
        `${fieldName} must have a time zone offset between -14:00 and +14:00`,
      );
    }
    offsetMinutes = sign * (offsetHours * 60 + offsetRest);
  }

  // Date.UTC maps the years 0 to 99 to 1900 to 1999; setUTCFullYear does not.
  const instant = new Date(0);
  instant.setUTCFullYear(year, month - 1, day);
  instant.setUTCHours(hour, minute - offsetMinutes, second, 0);
  const utcYear = instant.getUTCFullYear();
  if (utcYear < 1 || utcYear > 9999) {
    throw new BadRequestException(`${fieldName} must lie between the years 0001 and 9999 in UTC`);
  }

  return `${formatUtc(instant)}.${millisecondFraction(fraction)}Z`;
}

/** The storage form of an `xsd:dateTime` for `timestamp without time zone`, in UTC. */
export function normalizeDateTimeForOneDbStorage(value: string, fieldName: string): string {
  return normalizeAndValidateDateTimeLiteral(value, fieldName).replace('T', ' ').replace(/Z$/, '');
}

/**
 * The canonical `xsd:dateTime` of a stored `timestamp without time zone`, from PostgreSQL's text
 * form, which is in UTC; `undefined` when the text has another form.
 */
export function dateTimeFromStoredTimestamp(text: string): string | undefined {
  const match = STORED_TIMESTAMP_PATTERN.exec(text);

  if (!match) {
    return undefined;
  }

  const [, year = '', month, day, hour, minute, second, fraction = '', bc] = match;

  return `${xsdYear(year, bc)}-${month}-${day}T${hour}:${minute}:${second}.${millisecondFraction(fraction)}Z`;
}

/** The `xsd:date` of a stored `date`; `undefined` when the text has another form. */
export function dateFromStoredDate(text: string): string | undefined {
  const match = STORED_DATE_PATTERN.exec(text);

  if (!match) {
    return undefined;
  }

  const [, year = '', month, day, bc] = match;

  return `${xsdYear(year, bc)}-${month}-${day}`;
}

/** XSD 1.1 counts the year before 1 as 0000: the year N BC is -(N-1), and 1 BC is 0000. */
function xsdYear(year: string, bc: string | undefined): string {
  if (!bc) {
    return year;
  }
  const before = Number(year) - 1;

  return before === 0 ? '0000' : `-${String(before).padStart(4, '0')}`;
}

export function looksLikeDateTimeLexicalForm(value: string): boolean {
  return DATE_TIME_LOOKALIKE_PATTERN.test(value);
}

function formatUtc(instant: Date): string {
  const pad = (value: number, length = 2) => String(value).padStart(length, '0');

  return `${pad(instant.getUTCFullYear(), 4)}-${pad(instant.getUTCMonth() + 1)}-${pad(instant.getUTCDate())}T${pad(instant.getUTCHours())}:${pad(instant.getUTCMinutes())}:${pad(instant.getUTCSeconds())}`;
}

/** Three fraction digits: further ones, which only SQL outside the API can store, are dropped. */
function millisecondFraction(fraction: string): string {
  return fraction.slice(0, STORED_FRACTION_DIGITS).padEnd(STORED_FRACTION_DIGITS, '0');
}
