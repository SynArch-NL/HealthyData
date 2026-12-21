import { InvalidValueError } from '../../../src/domain/invalid-value.error';
import { describe, expect, it } from 'vitest';

import {
  dateFromStoredDate,
  dateTimeFromStoredTimestamp,
  isCalendarDate,
  normalizeAndValidateDateTimeLiteral,
} from '../../../src/domain/lexical/date-time';
import {
  isAbsoluteIri,
  isIriReference,
  normalizeAndValidateAbsoluteIri,
  normalizeAndValidateIriReference,
  percentEncodeRefused,
} from '../../../src/domain/lexical/uri';

describe('shared lexical helpers', () => {
  // The storage mapping writes this form as it is (tests/onedb-values/one-db-value.mapping.spec.ts).
  it('normalizes an xsd:dateTime to UTC and refuses one without a time zone', () => {
    expect(normalizeAndValidateDateTimeLiteral('2026-04-15T15:45:00+02:00', 'object.value')).toBe(
      '2026-04-15T13:45:00.000Z',
    );
    expect(() =>
      normalizeAndValidateDateTimeLiteral('2026-04-15T15:45:00', 'object.value'),
    ).toThrow(InvalidValueError);
    expect(() =>
      normalizeAndValidateDateTimeLiteral('2026-04-15T15:45:00', 'object.value'),
    ).toThrow('object.value must include an explicit timezone offset or Z');
  });

  it.each([
    ['0001-01-01T00:00:00Z', '0001-01-01T00:00:00.000Z'],
    ['0099-12-31T23:59:59Z', '0099-12-31T23:59:59.000Z'],
    ['2024-02-29T12:00:00Z', '2024-02-29T12:00:00.000Z'],
    // To the millisecond, the precision SHACL's comparisons of xsd:dateTime see; further digits are dropped.
    ['2026-04-15T13:45:00.123456Z', '2026-04-15T13:45:00.123Z'],
    ['2026-04-15T13:45:00.1239Z', '2026-04-15T13:45:00.123Z'],
    ['2026-04-15T13:45:00.123456789Z', '2026-04-15T13:45:00.123Z'],
    ['2026-04-15T13:45:00.12Z', '2026-04-15T13:45:00.120Z'],
    ['2026-03-29T04:30:00+02:00', '2026-03-29T02:30:00.000Z'],
    ['2026-12-31T24:00:00Z', '2027-01-01T00:00:00.000Z'],
    ['2026-04-15T13:45:00-14:00', '2026-04-16T03:45:00.000Z'],
  ])('normalizes the xsd:dateTime %s to %s', (value, canonical) => {
    expect(normalizeAndValidateDateTimeLiteral(value, 'object.value')).toBe(canonical);
  });

  it.each([
    ['2026-02-30T00:00:00Z', 'a calendar date'],
    ['2023-02-29T00:00:00Z', 'a calendar date'],
    ['April 15, 2026 13:45:00 Z', 'ISO 8601'],
    ['2026-04-15 13:45:00+02:00', 'ISO 8601'],
    ['2026-04-15T13:45:00z', 'ISO 8601'],
    ['-0001-01-01T00:00:00Z', 'ISO 8601'],
    ['10000-01-01T00:00:00Z', 'ISO 8601'],
    ['0000-01-01T00:00:00Z', 'a calendar date'],
    ['2026-04-15T24:00:01Z', 'a time of day'],
    ['2026-04-15T13:60:00Z', 'a time of day'],
    ['2026-04-15T13:45:00+14:01', 'offset'],
    ['2026-04-15T13:45:00+01:60', 'offset'],
    ['2026-04-15T24:00:00.5Z', 'a time of day'],
    ['2026-04-15T24:30:00Z', 'a time of day'],
    ['2026-04-15T13:45:60Z', 'a time of day'],
    ['2026-04-15T13:45Z', 'ISO 8601'],
    ['2026-04-15Z', 'ISO 8601'],
    ['0001-01-01T00:00:00+01:00', 'between the years 0001 and 9999'],
    ['9999-12-31T23:59:59-05:00', 'between the years 0001 and 9999'],
    ['9999-12-31T24:00:00Z', 'between the years 0001 and 9999'],
  ])('refuses the xsd:dateTime %s', (value, reason) => {
    expect(() => normalizeAndValidateDateTimeLiteral(value, 'object.value')).toThrow(reason);
  });

  it('reads a stored timestamp, which is in UTC, back as the canonical xsd:dateTime', () => {
    expect(dateTimeFromStoredTimestamp('0001-01-01 00:00:00')).toBe('0001-01-01T00:00:00.000Z');
    expect(dateTimeFromStoredTimestamp('2026-03-29 02:30:00')).toBe('2026-03-29T02:30:00.000Z');
    // Only SQL outside the API stores more than milliseconds; the read keeps the documented form.
    expect(dateTimeFromStoredTimestamp('2026-04-15 13:45:00.123456')).toBe(
      '2026-04-15T13:45:00.123Z',
    );
    expect(dateTimeFromStoredTimestamp('2026-04-15 13:45:00.1')).toBe('2026-04-15T13:45:00.100Z');
  });

  // Stored before HD refused them, or by SQL outside the API: read, so that they can be deleted.
  it('reads stored years after 9999 and before 1 as xsd:dateTime and xsd:date', () => {
    expect(dateTimeFromStoredTimestamp('10000-01-01 04:59:59')).toBe('10000-01-01T04:59:59.000Z');
    expect(dateTimeFromStoredTimestamp('0044-03-15 12:00:00 BC')).toBe('-0043-03-15T12:00:00.000Z');
    expect(dateTimeFromStoredTimestamp('0001-01-01 00:00:00 BC')).toBe('0000-01-01T00:00:00.000Z');
    expect(dateFromStoredDate('2026-04-15')).toBe('2026-04-15');
    expect(dateFromStoredDate('10000-01-01')).toBe('10000-01-01');
    expect(dateFromStoredDate('0044-03-15 BC')).toBe('-0043-03-15');
    expect(dateTimeFromStoredTimestamp('infinity')).toBeUndefined();
    expect(dateFromStoredDate('15/03/0044')).toBeUndefined();
  });

  it('knows the calendar from the year 1 to 9999, leap years included', () => {
    expect(isCalendarDate(1, 1, 1)).toBe(true);
    expect(isCalendarDate(99, 12, 31)).toBe(true);
    expect(isCalendarDate(2000, 2, 29)).toBe(true);
    expect(isCalendarDate(1900, 2, 29)).toBe(false);
    expect(isCalendarDate(2026, 2, 29)).toBe(false);
    expect(isCalendarDate(2026, 4, 31)).toBe(false);
    expect(isCalendarDate(0, 1, 1)).toBe(false);
    expect(isCalendarDate(10000, 1, 1)).toBe(false);
  });

  it('applies one IRI rule across callers, and trims', () => {
    expect(normalizeAndValidateAbsoluteIri('  https://example.org/a  ', 'subject.value')).toBe(
      'https://example.org/a',
    );
    expect(() => normalizeAndValidateAbsoluteIri('relative/path', 'subject.value')).toThrow(
      'subject.value must be an absolute IRI',
    );
    expect(() => normalizeAndValidateAbsoluteIri('   ', 'subject.value')).toThrow(
      'subject.value must not be empty',
    );
    expect(normalizeAndValidateIriReference(' ../a#x ', 'object.value')).toBe('../a#x');
    // XSD allows an xsd:anyURI of no characters, the empty relative reference.
    expect(normalizeAndValidateIriReference('  ', 'object.value')).toBe('');
    expect(percentEncodeRefused('urn:a> b%z%41\u0085')).toBe('urn:a%3E%20b%25z%41%C2%85');
    expect(percentEncodeRefused('urn:a\u202Eb')).toBe('urn:a%E2%80%AEb');
    expect(percentEncodeRefused('urn:a\u061C\u2028b')).toBe('urn:a%D8%9C%E2%80%A8b');
    expect(() => normalizeAndValidateIriReference('a b', 'object.value')).toThrow(
      'object.value must be an IRI reference',
    );
  });

  // ADR 0009: the characters that Turtle's IRIREF refuses and RFC 3987 does not allow; the authority
  // and the path are not parsed, so a host or port that a URL parser refuses is an IRI.
  it.each([
    'http://x',
    'https://example.org/path?q=1#f',
    'HTTP://EXAMPLE.ORG',
    'http:foo',
    'http:',
    'http://',
    'file:///tmp/x',
    'mailto:',
    'urn:a',
    'a:',
    'x:y:z',
    'tel:+31',
    'data:text/plain,hi',
    'javascript:alert(1)',
    'urn:healthydata:onedb:meta:x',
    'http://é.org/ü',
    'http://[::1]:8080/',
    'http://[fe80::1%25eth0]',
    'http://a.1',
    'http://999.999.999.999',
    'https://example.org:abc',
    'http://exa%41mple.org/%7e',
    'urn:emoji:\u{1F600}',
    // The characters just outside the refused ranges.
    'urn:a!b',
    'urn:a~b',
    'urn:a\u00A0b',
    'urn:a\u200Db',
    'urn:a\u2010b',
    'urn:a\u202Fb',
    'urn:a\u2065b',
    'urn:a\u206Ab',
    'urn:a\u061Bb',
    'urn:a\u061Db',
    'urn:a\u2027b',
  ])('takes %j as an absolute IRI', (candidate) => {
    expect(isAbsoluteIri(candidate)).toBe(true);
    expect(isIriReference(candidate)).toBe(true);
  });

  it.each([
    '',
    'abc',
    '../a',
    '#x',
    '//host/path',
    '13:45:00',
    '1abc:x',
    '-a:x',
    '2026-04-15T13:45:00Z',
  ])('takes %j as a relative IRI reference only', (candidate) => {
    expect(isAbsoluteIri(candidate)).toBe(false);
    expect(isIriReference(candidate)).toBe(true);
  });

  it.each([
    'https://example.org/x y',
    'Note: hi',
    'Tijd: 13:45',
    'http://x\n',
    'http://x\t',
    'http://x\u0000',
    'http://x\u007f',
    'http://x\u0085',
    'http://x\u009F',
    'http://x\u0080',
    'http://x\u001F',
    'http://a/> <http://evil/',
    'http://exa<mple.org',
    'http://a/"b',
    'http://a/{b}',
    'http://exa|mple.org',
    'http://a/^b',
    'http://a/`b',
    'C:\\path',
    'http://a/%',
    'http://a/%4',
    'http://a/%zz',
    // RFC 3987 §4.1: the bidirectional formatting characters LRM, RLM, LRE, RLE, PDF, LRO and RLO.
    'https://example.org/\u202E1-tneitap',
    'urn:a\u200Eb',
    'urn:a\u200Fb',
    'urn:a\u202Ab',
    'urn:a\u202Bb',
    'urn:a\u202Cb',
    'urn:a\u202Db',
    // And the isolates LRI, RLI, FSI and PDI, which Unicode added after RFC 3987.
    'urn:a\u2066b',
    'urn:a\u2067b',
    'urn:a\u2068b',
    'urn:a\u2069b',
    // ALM, which Unicode added with the isolates, and the line and paragraph separators.
    'urn:a\u061Cb',
    'urn:a\u2028b',
    'urn:a\u2029b',
  ])('refuses %j as an IRI', (candidate) => {
    expect(isAbsoluteIri(candidate)).toBe(false);
    expect(isIriReference(candidate)).toBe(false);
  });
});
