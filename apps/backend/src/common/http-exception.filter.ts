import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { ApiResponse } from '@toy-price/api-types';
import type { Response } from 'express';
import { sanitizeErrorSummary } from './error-sanitize.util';

/** 全局异常过滤器：统一返回 ApiResponse 错误结构 */
@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let message = 'Internal server error';

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const exceptionResponse = exception.getResponse();
      if (typeof exceptionResponse === 'string') {
        message = exceptionResponse;
      } else if (typeof exceptionResponse === 'object' && exceptionResponse !== null) {
        const msg = (exceptionResponse as { message?: string | string[] }).message;
        if (Array.isArray(msg)) {
          message = msg.join('; ');
        } else if (typeof msg === 'string') {
          message = msg;
        }
      }
    } else {
      const sanitized = sanitizeErrorSummary(exception, 400);
      this.logger.error(`Unhandled exception: ${sanitized}`);
    }

    const body: ApiResponse<null> = {
      code: status,
      message,
      data: null,
      timestamp: new Date().toISOString(),
    };

    response.status(status).json(body);
  }
}
