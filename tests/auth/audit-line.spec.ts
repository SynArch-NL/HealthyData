import type { FastifyRequest } from 'fastify';
import { describe, expect, it } from 'vitest';

import {
  AUDIT_TEXT_MAX_LENGTH,
  auditJson,
  auditRoute,
  boundedText,
} from '../../src/auth/audit-line';

describe('audit lines', () => {
  it('escapes characters that could break or disguise a line, and parses back to the same value', () => {
    // DEL, a C1 control (NEL), a right-to-left override, a zero-width space, line and paragraph
    // separators, and a format character outside the BMP (a language tag).
    const value = 'a\u007fb\u0085c\u202ed\u200be\u2028f\u2029g\u{E0001}h';
    const json = auditJson({ subject: value, count: 2 });

    expect(json).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
    expect(json).toBe(
      '{"subject":"a\\u007fb\\u0085c\\u202ed\\u200be\\u2028f\\u2029g\\udb40\\udc01h","count":2}',
    );
    expect(JSON.parse(json)).toEqual({ subject: value, count: 2 });
  });

  it('leaves ordinary text, including non-ASCII letters, as JSON.stringify writes it', () => {
    const line = {
      event: 'request',
      client: 'ehr-api',
      onBehalfOf: 'urn:user:Zoë "Ω"\n',
      route: '/triples',
    };
    expect(auditJson(line)).toBe(JSON.stringify(line));
  });

  it('bounds a caller-chosen text by characters, not UTF-16 units, and marks the cut', () => {
    expect(boundedText('reader')).toBe('reader');
    const exact = 'x'.repeat(AUDIT_TEXT_MAX_LENGTH);
    expect(boundedText(exact)).toBe(exact);
    const long = '😀'.repeat(AUDIT_TEXT_MAX_LENGTH + 10);
    const bounded = boundedText(long);
    expect(Array.from(bounded.replace('…[truncated]', ''))).toHaveLength(AUDIT_TEXT_MAX_LENGTH);
    expect(bounded.endsWith('😀…[truncated]')).toBe(true);
  });

  it('names the matched route pattern, or the bounded path of a request that matches none', () => {
    const matched = {
      routeOptions: { url: '/triples/:id' },
      url: '/triples/42',
    } as unknown as FastifyRequest;
    const unmatched = {
      routeOptions: {},
      url: `/${'a'.repeat(1000)}`,
    } as unknown as FastifyRequest;
    expect(auditRoute(matched)).toBe('/triples/:id');
    expect(auditRoute(unmatched)).toBe(`/${'a'.repeat(AUDIT_TEXT_MAX_LENGTH - 1)}…[truncated]`);
  });

  it.each([
    ['/nowhere?subject=urn:patient:42', '/nowhere'],
    ['/nowhere?a=1?b=2#c', '/nowhere'],
    ['/nowhere#urn:patient:42', '/nowhere'],
    ['/nowhere%3Fa/b', '/nowhere%3Fa/b'],
    ['?subject=urn:patient:42', ''],
    [`/nowhere?${'a'.repeat(1000)}`, '/nowhere'],
  ])('names the path of %s, which matches no route, without its query string', (url, path) => {
    expect(auditRoute({ routeOptions: {}, url } as unknown as FastifyRequest)).toBe(path);
  });
});
