import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';
import type { Request, Response } from 'express';
import { createLogger } from '@producttruth/logger';
import type { ApiErrorResponse } from '@producttruth/shared-contracts';

const logger = createLogger({ service: 'api-exception-filter' });

@Catch()
export class GlobalHttpExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const requestIdHeader = request.headers['x-request-id'];
    const requestId = typeof requestIdHeader === 'string' ? requestIdHeader : undefined;

    let statusCode = HttpStatus.INTERNAL_SERVER_ERROR;
    let errorCode = 'INTERNAL_SERVER_ERROR';
    let message = 'An unexpected internal error occurred.';
    let details: unknown;

    if (exception instanceof HttpException) {
      statusCode = exception.getStatus();
      const resBody = exception.getResponse();
      if (typeof resBody === 'string') {
        message = resBody;
      } else if (typeof resBody === 'object' && resBody !== null) {
        const obj = resBody as Record<string, unknown>;
        message = typeof obj.message === 'string' ? obj.message : exception.message;
        errorCode = typeof obj.errorCode === 'string' ? obj.errorCode : `HTTP_${statusCode}`;
        details = obj.details;
      }
    } else if (exception instanceof Error) {
      logger.error('Unhandled API exception', {
        request_id: requestId,
        error_code: 'UNHANDLED_EXCEPTION',
        path: request.url,
        errorMessage: exception.message,
      });
    }

    const payload: ApiErrorResponse = {
      statusCode,
      errorCode,
      message,
      requestId,
      details,
      timestamp: new Date().toISOString(),
    };

    response.status(statusCode).json(payload);
  }
}
