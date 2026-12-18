import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import {
  dateFromStoredDate,
  dateTimeFromStoredTimestamp,
  isCalendarDate,
  looksLikeDateTimeLexicalForm,
  normalizeAndValidateDateTimeLiteral,
  normalizeDateTimeForOneDbStorage,
} from '../../../src/domain/lexical/date-time';
import {
  looksLikeAbsoluteUri,
  normalizeAndValidateAbsoluteUri,
} from '../../../src/domain/lexical/uri';

describe('shared lexical helpers', () => {
  it('normalizes xsd:dateTime values consistently for API and OneDB storage paths', () => {
    expect(normalizeAndValidateDateTimeLiteral('2026-04-15T15:45:00+02:00', 'object.value')).toBe(
      '2026-04-15T13:45:00.000Z',
    );
    expect(
      normalizeDateTimeForOneDbStorage('2026-04-15T15:45:00+02:00', 'xsd:dateTime values'),
    ).toBe('2026-04-15 13:45:00.000');
    expect(looksLikeDateTimeLexicalForm('2026-04-15T15:45:00+02:00')).toBe(true);
    expect(looksLikeDateTimeLexicalForm('2026-04-15T15:45:00')).toBe(true);
    expect(() =>
      normalizeAndValidateDateTimeLiteral('2026-04-15T15:45:00', 'object.value'),
    ).toThrow(BadRequestException);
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
    expect(
      normalizeDateTimeForOneDbStorage('2026-04-15T13:45:00.123456Z', 'xsd:dateTime values'),
    ).toBe('2026-04-15 13:45:00.123');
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

  it('applies one absolute-URI validation rule across callers', () => {
    expect(normalizeAndValidateAbsoluteUri('  https://example.org/a  ', 'subject.value')).toBe(
      'https://example.org/a',
    );
    expect(looksLikeAbsoluteUri('https://example.org/a')).toBe(true);
    expect(looksLikeAbsoluteUri('relative/path')).toBe(false);
    expect(() => normalizeAndValidateAbsoluteUri('relative/path', 'subject.value')).toThrow(
      BadRequestException,
    );
  });

  it.each([
    'http://x',
    'https://example.org/path?q=1#f',
    'HTTP://EXAMPLE.ORG',
    'http:foo',
    'http:/foo',
    'ftp:h',
    'ws://h',
    'wss://h:443/x',
    'http://user:pw@h/',
    'http://h:',
    'http://1.2.3.4',
    'http://[::1]',
    'http://[::1]:8080/',
    'http://exa_mple.org',
    'http://a..b',
    'http://é.org',
    'https://example.org/x y',
    'http://x ',
    ' http://x',
    'file://',
    'file:///tmp/x',
    'mailto:x',
    'mailto:',
    'urn:a',
    'a:',
    'urn:healthydata:onedb:meta:x',
    'tel:+31',
    'data:text/plain,hi',
    'x:y:z',
    'Tijd: 13:45',
    'Note: hi',
    'Error: something went wrong',
    'javascript:alert(1)',
    'about:blank',
    'C:\\path',
    // IPv4 in its short, hexadecimal and octal forms, a trailing dot, an IPv4-mapped IPv6 address, a port
    // with leading zeros, a label that only looks numeric.
    'http://1.2.3',
    'http://0x7f.1',
    'http://127.1',
    'http://1.2.3.4.',
    'http://[::ffff:1.2.3.4]',
    'http://012.1.1.1',
    'http://0x.1',
    'http://0x',
    'http://4294967295',
    'http://1.2.65535',
    'http://1.a',
    'http://h:0000080',
    'http://[::1]:80',
    'http://1.2.3.4:',
    'http://exa%41mple.org',
  ])('takes %j as an absolute URI, as the WHATWG URL parser does', (candidate) => {
    expect(looksLikeAbsoluteUri(candidate)).toBe(true);
  });

  it.each([
    '',
    'abc',
    '13:45:00',
    '2026-04-15T13:45:00Z',
    'key=value',
    '1abc:x',
    'http:',
    'http://',
    'https://exa mple.org',
    'https://[bad',
    'https://example.org:abc',
    'https://example.org:99999',
    'http://a:b:c',
    'http://exa<mple.org',
    'http://exa|mple.org',
    // An invalid IPv4 address when the last label is a number, an invalid IPv6 address, a port that does
    // not fit a number.
    'http://999.999.999.999',
    'http://[::::]',
    'http://h:999999999999999999999999',
    'http://1.2.3.4.5',
    'http://12345678901',
    'http://08.1.1.1',
    'http://1.2.3.256',
    'http://[1.2.3.4]',
    'http://1..2',
    'http://4294967296',
    'http://1.2.65536',
    'http://a.1',
    'http://a.0x1',
    'http://[fe80::1%25eth0]',
  ])('does not take %j as an absolute URI', (candidate) => {
    expect(looksLikeAbsoluteUri(candidate)).toBe(false);
  });
});
