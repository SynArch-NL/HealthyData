import {
  ArgumentsHost,
  Controller,
  HttpCode,
  HttpException,
  Logger,
  Post,
  ServiceUnavailableException,
} from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { configureHttpApp } from '../../src/app.setup';
import { createHttpAdapter } from '../../src/http-adapter';
import { AllExceptionsFilter } from '../../src/common/filters/all-exceptions.filter';
import { ConfigModule } from '../../src/config/config.module';
import { InvalidValueError } from '../../src/domain/invalid-value.error';
import { ValidationFailedException } from '../../src/validation/shacl/validation.exception';
import { testConfig } from '../test-config.helper';

/** Characters a log line must never carry raw: controls (C0 other than line feed and tab, C1), format characters, separators. */
const RAW_DISGUISING = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\p{Cf}\p{Zl}\p{Zp}]/u;

@Controller()
class WriteController {
  @Post('write') @HttpCode(200) write() {
    return { ok: true };
  }
}

/** A module of WriteController with HD's configuration, which `configureHttpApp` reads. */
const writeModule = () =>
  Test.createTestingModule({
    imports: [ConfigModule.forRoot(testConfig())],
    controllers: [WriteController],
  }).compile();

describe('AllExceptionsFilter', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('logs handled HttpException 5xx responses as warnings instead of unhandled errors', () => {
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { host, send } = createHttpHost('GET', '/health');

    new AllExceptionsFilter().catch(
      new ServiceUnavailableException('Database is unavailable'),
      host,
    );

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: 503,
        message: 'Database is unavailable',
        method: 'GET',
        path: '/health',
      }),
    );
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('Handled HTTP exception 503 on GET /health'),
    );
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("answers a value that the domain refuses as the caller's 400, without a log line", () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { host, send } = createHttpHost('POST', '/triples');

    new AllExceptionsFilter().catch(new InvalidValueError('object.value must not be empty'), host);

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 400, message: 'object.value must not be empty' }),
    );
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it('passes on the machine-readable code and retryability of a handled exception', () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { host, send } = createHttpHost('POST', '/triples/batch');

    new AllExceptionsFilter().catch(
      new ServiceUnavailableException({
        code: 'ValidationResourceLimit',
        message: 'SHACL dataset triple limit exceeded',
        retryable: false,
      }),
      host,
    );

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: 503,
        message: 'SHACL dataset triple limit exceeded',
        code: 'ValidationResourceLimit',
        retryable: false,
      }),
    );
  });

  it('passes on the truncated marker of a validation report that was cut, and adds none to one that was not', () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const error = {
      code: 'MinCountViolation' as const,
      shapeId: 'urn:s',
      subject: 'urn:a',
      message: 'm',
    };
    const cut = createHttpHost('POST', '/triples/batch');
    new AllExceptionsFilter().catch(
      new ValidationFailedException({
        valid: false,
        errors: [error],
        appliedShapeIds: ['urn:s'],
        truncated: true,
      }),
      cut.host,
    );
    expect(cut.send).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: 400,
        errors: [error],
        appliedShapeIds: ['urn:s'],
        truncated: true,
      }),
    );
    const whole = createHttpHost('POST', '/triples/batch');
    new AllExceptionsFilter().catch(
      new ValidationFailedException({ valid: false, errors: [error], appliedShapeIds: ['urn:s'] }),
      whole.host,
    );
    expect(whole.send.mock.calls[0]?.[0]).not.toHaveProperty('truncated');
  });

  it('adds no code when the exception has none', () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { host, send } = createHttpHost('GET', '/health');

    new AllExceptionsFilter().catch(
      new ServiceUnavailableException('Database is unavailable'),
      host,
    );

    const payload = send.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(payload).not.toHaveProperty('code');
    expect(payload).not.toHaveProperty('retryable');
  });

  it('keeps logging unexpected non-HttpException failures as errors', () => {
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { host, send } = createHttpHost('POST', '/triples');

    new AllExceptionsFilter().catch(new Error('boom'), host);

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: 500,
        message: 'Internal server error',
        method: 'POST',
        path: '/triples',
      }),
    );
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('Unhandled exception on POST /triples: Internal server error'),
      expect.any(String),
    );
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('logs the route pattern of a matched route, not its URL, and the bounded path of an unmatched one', () => {
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const matched = createHttpHost('GET', '/triples/urn:patient:42', '/triples/:id');
    new AllExceptionsFilter().catch(
      new ServiceUnavailableException('Database is unavailable'),
      matched.host,
    );
    const unmatched = createHttpHost('GET', `/${'a'.repeat(1000)}`);
    new AllExceptionsFilter().catch(
      new ServiceUnavailableException('Database is unavailable'),
      unmatched.host,
    );

    expect(warnSpy.mock.calls.map(([line]) => String(line))).toEqual([
      'Handled HTTP exception 503 on GET /triples/:id: Database is unavailable',
      `Handled HTTP exception 503 on GET /${'a'.repeat(255)}…[truncated]: Database is unavailable`,
    ]);
    // The caller still gets its own path back.
    expect(matched.send).toHaveBeenCalledWith(
      expect.objectContaining({ path: '/triples/urn:patient:42' }),
    );
  });

  it('logs a refused error that is not a FastifyError with its code only, not its message, which can quote a header', () => {
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const refused = Object.assign(
      new Error('Unsupported Media Type: text/x\u009b2J\u0085FAKE LOG LINE'),
      {
        statusCode: 415,
        code: 'FST_ERR_CTP_INVALID_MEDIA_TYPE',
      },
    );
    const { host, send } = createHttpHost('POST', '/write?FAKE=1', '/write');

    new AllExceptionsFilter().catch(refused, host);

    expect(send).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 415 }));
    expect(warnSpy).toHaveBeenCalledWith(
      'Refused request 415 on POST /write: FST_ERR_CTP_INVALID_MEDIA_TYPE',
    );
    expect(errorSpy).not.toHaveBeenCalled();
  });

  // NestJS 12's adapter maps a request that the client aborted to an HttpException with the
  // error of the request as its cause (mapException); on NestJS 11 the error arrived as it was.
  it('logs a request that the client aborted, which the adapter hands over as an HttpException', () => {
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const aborted = Object.assign(new Error('aborted'), { code: 'ECONNRESET', statusCode: 400 });
    const fastifyError = Object.assign(new Error('Body cannot be empty'), {
      name: 'FastifyError',
      code: 'FST_ERR_CTP_EMPTY_JSON_BODY',
      statusCode: 400,
    });
    const { host } = createHttpHost('POST', '/write', '/write');

    new AllExceptionsFilter().catch(new HttpException('aborted', 400, { cause: aborted }), host);
    // A FastifyError is logged by logRefusedRequests, so the filter does not log it again; an
    // HttpException that HD throws has no such cause.
    new AllExceptionsFilter().catch(
      new HttpException('Body cannot be empty', 400, { cause: fastifyError }),
      host,
    );
    new AllExceptionsFilter().catch(new HttpException('Bad request', 400), host);

    expect(warnSpy.mock.calls.map(([line]) => String(line))).toEqual([
      'Refused request 400 on POST /write: ECONNRESET',
    ]);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('names no code for a refused request whose code is missing, too long or not plain', () => {
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    for (const code of [undefined, 'A'.repeat(65), 'X\u009b2JFAKE', 'fst_err_lowercase']) {
      const refused = Object.assign(new Error('refused'), {
        statusCode: 400,
        ...(code !== undefined ? { code } : {}),
      });
      new AllExceptionsFilter().catch(refused, createHttpHost('POST', '/write', '/write').host);
    }
    expect(warnSpy.mock.calls.map(([line]) => String(line))).toEqual(
      Array(4).fill('Refused request 400 on POST /write: no error code'),
    );
  });

  it('bounds and escapes the message of a handled 5xx, which can come from the validation worker', () => {
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const message = `worker failed: x\u009b2J\n[Nest] forged ${'z'.repeat(300)}`;
    const { host } = createHttpHost('POST', '/validation/dataset', '/validation/dataset');

    new AllExceptionsFilter().catch(
      new ServiceUnavailableException({ code: 'ValidationEngineFailure', message }),
      host,
    );

    const line = String(warnSpy.mock.calls[0]?.[0]);
    expect(line).not.toMatch(RAW_DISGUISING);
    expect(line).toContain('worker failed: x\\u009b2J\\u000a[Nest] forged');
    expect(line.endsWith('…[truncated]')).toBe(true);
  });

  it('escapes disguising characters in the stack of an unhandled error and keeps its lines', () => {
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { host } = createHttpHost('POST', '/triples?FAKE=1', '/triples');

    new AllExceptionsFilter().catch(
      new Error('invalid value admin\u202e evil\u2028[Nest] forged\n[Nest] second'),
      host,
    );

    const [line, stack] = errorSpy.mock.calls[0] as [string, string];
    expect(line).toBe('Unhandled exception on POST /triples: Internal server error');
    expect(stack).not.toMatch(RAW_DISGUISING);
    // The message, the stack's first line, is escaped completely; the frames keep their lines.
    const [first, ...frames] = stack.split('\n');
    expect(first).toBe(
      'Error: invalid value admin\\u202e evil\\u2028[Nest] forged\\u000a[Nest] second',
    );
    expect(frames.length).toBeGreaterThan(0);
  });

  it('keeps a header the caller chose out of the log of a real refused request', async () => {
    const moduleRef = await writeModule();
    const app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    // The filter and the onError hook that logs what Fastify refused, as the application sets them.
    configureHttpApp(app, { enableSwagger: false });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      // Node hands header bytes 0x80-0xFF over as Latin-1, so a header can carry C1 controls.
      const response = await app.inject({
        method: 'POST',
        url: '/write?FAKE=1',
        headers: { 'content-type': 'text/x\u009b2J\u0085FAKE' },
        payload: 'x',
      });
      expect(response.statusCode).toBe(415);
    } finally {
      await app.close();
    }

    const logged = [...warnSpy.mock.calls, ...errorSpy.mock.calls].flat().map(String);
    expect(logged).toContain('Refused request 415 on POST /write: FST_ERR_CTP_INVALID_MEDIA_TYPE');
    for (const text of logged) {
      expect(text).not.toMatch(RAW_DISGUISING);
      expect(text).not.toContain('FAKE');
    }
  });

  it('logs each request Fastify refuses once, with its code, and answers with a fixed text', async () => {
    const moduleRef = await writeModule();
    const app = moduleRef.createNestApplication<NestFastifyApplication>(
      createHttpAdapter({ HTTP_BODY_LIMIT_BYTES: 1024 }),
    );
    configureHttpApp(app, { enableSwagger: false });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const json = { 'content-type': 'application/json' };
    const cases = [
      [
        { headers: { 'content-type': 'text/x-unknown' }, payload: 'x' },
        415,
        'Unsupported Media Type',
        'FST_ERR_CTP_INVALID_MEDIA_TYPE',
      ],
      [
        { headers: json, payload: '' },
        400,
        "Body cannot be empty when content-type is set to 'application/json'",
        'FST_ERR_CTP_EMPTY_JSON_BODY',
      ],
      [
        { headers: json, payload: '{"a":' },
        400,
        "Body is not valid JSON but content-type is set to 'application/json'",
        'FST_ERR_CTP_INVALID_JSON_BODY',
      ],
      [
        { headers: json, payload: JSON.stringify({ a: 'x'.repeat(2048) }) },
        413,
        'Request body is too large.',
        'FST_ERR_CTP_BODY_TOO_LARGE',
      ],
    ] as const;
    try {
      for (const [request, status, message, code] of cases) {
        warnSpy.mockClear();
        const response = await app.inject({ method: 'POST', url: '/write?FAKE=1', ...request });
        expect([response.statusCode, response.json().message]).toEqual([status, message]);
        expect(warnSpy.mock.calls.map(([line]) => String(line))).toEqual([
          `Refused request ${status} on POST /write: ${code}`,
        ]);
      }
      // A route that does not exist has no pattern: the line names its path (#104).
      warnSpy.mockClear();
      const unmatched = { method: 'POST', url: '/nowhere?FAKE=1', headers: json } as const;
      expect((await app.inject({ ...unmatched, payload: '' })).statusCode).toBe(400);
      expect(warnSpy.mock.calls.map(([line]) => String(line))).toEqual([
        'Refused request 400 on POST /nowhere: FST_ERR_CTP_EMPTY_JSON_BODY',
      ]);
    } finally {
      await app.close();
    }
    expect(errorSpy).not.toHaveBeenCalled();
  });
});

function createHttpHost(
  method: string,
  url: string,
  routePattern?: string,
): {
  host: ArgumentsHost;
  send: ReturnType<typeof vi.fn>;
} {
  const send = vi.fn();
  const response = {
    status: vi.fn().mockReturnValue({
      send,
    }),
  };
  const request = {
    method,
    url,
    routeOptions: routePattern !== undefined ? { url: routePattern } : {},
  };

  return {
    host: {
      switchToHttp: () => ({
        getResponse: () => response,
        getRequest: () => request,
      }),
    } as ArgumentsHost,
    send,
  };
}
