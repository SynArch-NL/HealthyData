import { ArgumentsHost, Logger, ServiceUnavailableException } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AllExceptionsFilter } from '../../src/common/filters/all-exceptions.filter';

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

  it('adds no code when the exception has none', () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { host, send } = createHttpHost('GET', '/health');

    new AllExceptionsFilter().catch(new ServiceUnavailableException('Database is unavailable'), host);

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
});

function createHttpHost(method: string, url: string): {
  host: ArgumentsHost;
  send: ReturnType<typeof vi.fn>;
} {
  const send = vi.fn();
  const response = {
    status: vi.fn().mockReturnValue({
      send,
    }),
  };
  const request = { method, url };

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
