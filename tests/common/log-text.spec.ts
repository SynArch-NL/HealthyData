import { describe, expect, it } from 'vitest';

import {
  boundedText,
  escapeLogText,
  LOG_TEXT_MAX_LENGTH,
  stackForLog,
} from '../../src/common/log-text';

/** Controls (C0 but line feed and tab, DEL, C1), format characters and separators: never raw in a log line. */
const RAW_DISGUISING = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\p{Cf}\p{Zl}\p{Zp}]/u;

describe('log text', () => {
  it('escapes every disguising character, and keeps line feeds and tabs only when asked', () => {
    expect(escapeLogText('a\nb\tc\u001b[31md\u009be')).toBe(
      'a\\u000ab\\u0009c\\u001b[31md\\u009be',
    );
    expect(escapeLogText('a\nb\tc\u001b', true)).toBe('a\nb\tc\\u001b');
  });

  it('bounds a text to a given length', () => {
    expect(boundedText('x'.repeat(10), 4)).toBe('xxxx…[truncated]');
    expect(boundedText('x'.repeat(LOG_TEXT_MAX_LENGTH))).toBe('x'.repeat(LOG_TEXT_MAX_LENGTH));
  });

  it('escapes the first line of a stack completely, line feeds included, and keeps the frames', () => {
    // A value PostgreSQL refused, quoted in the message: a terminal escape, a forged line, a C1 control.
    const error = new Error(
      'invalid input syntax for type bigint: "x\u001b[31m\r\n[Nest] forged\u009b"',
    );
    const stack = stackForLog(error)!;
    const [first, ...frames] = stack.split('\n');

    expect(first).toBe(
      'Error: invalid input syntax for type bigint: "x\\u001b[31m\\u000d\\u000a[Nest] forged\\u009b"',
    );
    expect(frames.length).toBeGreaterThan(0);
    expect(frames.every((frame) => frame.startsWith('    at '))).toBe(true);
    expect(stack).not.toMatch(RAW_DISGUISING);
  });

  it('bounds a long first line', () => {
    const stack = stackForLog(new Error('x'.repeat(5000)))!;
    expect(stack.split('\n')[0]).toBe(
      `Error: ${'x'.repeat(LOG_TEXT_MAX_LENGTH - 'Error: '.length)}…[truncated]`,
    );
  });

  it('escapes a stack completely when its first line is not the error as it is now', () => {
    const error = new Error('first');
    // V8 formats a stack on first access; after that a changed message no longer matches its first line.
    expect(error.stack?.startsWith('Error: first')).toBe(true);
    error.message = 'changed\n[Nest] forged';
    const stack = stackForLog(error)!;
    expect(stack).not.toContain('\n');
    expect(stack.startsWith('Error: first\\u000a    at ')).toBe(true);
  });

  it('gives nothing for something that is no error with a stack', () => {
    expect(stackForLog('boom')).toBeUndefined();
    expect(stackForLog({ stack: 'x' })).toBeUndefined();
  });
});
