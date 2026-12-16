import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Response } from 'express';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('ExceptionFilter');

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let message: string | string[] = 'Internal server error';

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      message = this.httpExceptionMessage(exception, message);
    } else if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      ({ status, message } = this.prismaRequestError(exception, status, message));
    } else if (exception instanceof Prisma.PrismaClientValidationError) {
      status = HttpStatus.BAD_REQUEST;
      message = 'Invalid data supplied';
    } else if (exception instanceof Error) {
      if (exception.message?.startsWith('Invalid ')) {
        status = HttpStatus.BAD_REQUEST;
        message = exception.message;
      } else {
        this.logger.error(`${request.method} ${request.url} -> ${exception.message}`, exception.stack);
      }
    }

    response.status(status).json({
      statusCode: status,
      message,
      path: request.url,
      timestamp: new Date().toISOString(),
    });
  }

  /** Human-readable message extracted from an HttpException response body. */
  private httpExceptionMessage(exception: HttpException, fallback: string | string[]): string | string[] {
    const res = exception.getResponse();
    let message: string | string[] = fallback;
    if (typeof res === 'string') message = res;
    else if (typeof res === 'object' && res) {
      const body = res as { message?: string | string[]; error?: string };
      message = body.message || body.error || fallback;
    }
    return message;
  }

  /** Maps a known Prisma request error code to an HTTP status and message. */
  private prismaRequestError(
    exception: Prisma.PrismaClientKnownRequestError,
    status: HttpStatus,
    message: string | string[],
  ): { status: HttpStatus; message: string | string[] } {
    if (exception.code === 'P2002') {
      const target = (exception.meta as any)?.target;
      let targetLabel = '';
      if (target) {
        const joined = Array.isArray(target) ? target.join(', ') : target;
        targetLabel = ` (${joined})`;
      }
      return {
        status: HttpStatus.CONFLICT,
        message: `A record with this value already exists${targetLabel}`,
      };
    }
    if (exception.code === 'P2025') {
      return { status: HttpStatus.NOT_FOUND, message: 'Record not found' };
    }
    if (exception.code === 'P2003') {
      return { status: HttpStatus.BAD_REQUEST, message: 'Related record does not exist or is still in use' };
    }
    this.logger.error(`Prisma ${exception.code}: ${exception.message}`);
    return { status: HttpStatus.BAD_REQUEST, message: 'Database request failed' };
  }
}
