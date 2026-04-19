import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';

interface ErrorPayload {
  statusCode: number;
  message: string;
  method: string;
  path: string;
  timestamp: string;
  errors?: unknown;
  appliedShapeIds?: unknown;
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const response = http.getResponse<FastifyReply>();
    const request = http.getRequest<FastifyRequest>();
    const statusCode =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    if (statusCode >= HttpStatus.INTERNAL_SERVER_ERROR) {
      const stack = exception instanceof Error ? exception.stack : undefined;

      this.logger.error('Unhandled exception', stack);
    }

    const payload: ErrorPayload = {
      statusCode,
      message: resolveErrorMessage(exception),
      method: request.method,
      path: request.url,
      timestamp: new Date().toISOString(),
      ...resolveErrorDetails(exception),
    };

    response.status(statusCode).send(payload);
  }
}

function resolveErrorMessage(exception: unknown): string {
  if (!(exception instanceof HttpException)) {
    return 'Internal server error';
  }

  const response = exception.getResponse();

  if (typeof response === 'string') {
    return response;
  }

  if (typeof response === 'object' && response !== null && 'message' in response) {
    const message = (response as { message?: unknown }).message;

    if (typeof message === 'string') {
      return message;
    }

    if (Array.isArray(message)) {
      return message.filter((value): value is string => typeof value === 'string').join(', ');
    }
  }

  return exception.message;
}

function resolveErrorDetails(exception: unknown): Pick<ErrorPayload, 'errors' | 'appliedShapeIds'> {
  if (!(exception instanceof HttpException)) {
    return {};
  }

  const response = exception.getResponse();

  if (typeof response !== 'object' || response === null) {
    return {};
  }

  const payload = response as {
    errors?: unknown;
    appliedShapeIds?: unknown;
  };

  return {
    ...(payload.errors !== undefined ? { errors: payload.errors } : {}),
    ...(payload.appliedShapeIds !== undefined
      ? { appliedShapeIds: payload.appliedShapeIds }
      : {}),
  };
}
