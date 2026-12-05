import {
  ArgumentsHost,
  CallHandler,
  Catch,
  ExceptionFilter,
  ExecutionContext,
  HttpException,
  Injectable,
  NestInterceptor,
  NestMiddleware,
} from "@nestjs/common";
import type { NextFunction, Response } from "express";
import type { Logger } from "pino";
import { Observable, tap } from "rxjs";
import { v7 as uuidv7 } from "uuid";
import type { AppRequest } from "./request";

/** Assigns a request id (never trusted from the client) and echoes it in X-Request-Id. */
@Injectable()
export class RequestIdMiddleware implements NestMiddleware {
  use(req: AppRequest, res: Response, next: NextFunction): void {
    req.requestId = uuidv7();
    res.setHeader("X-Request-Id", req.requestId);
    next();
  }
}

/** One structured line per request: method, route pattern (not the raw URL), status, duration. */
@Injectable()
export class AccessLogInterceptor implements NestInterceptor {
  constructor(private readonly log: Logger) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const started = process.hrtime.bigint();
    const req = ctx.switchToHttp().getRequest<AppRequest>();
    const res = ctx.switchToHttp().getResponse<Response>();
    const route = (req.route as { path?: string } | undefined)?.path ?? "unmatched";
    return next.handle().pipe(
      tap({
        next: () => this.write(req, route, res.statusCode, started),
      }),
    );
  }

  write(req: AppRequest, route: string, status: number, started: bigint): void {
    this.log.info({
      requestId: req.requestId,
      method: req.method,
      route,
      status,
      ms: Number(process.hrtime.bigint() - started) / 1e6,
      userId: req.auth?.userId,
      orgId: req.tenant?.orgId,
    });
  }
}

/** Maps errors to a small JSON body. Never returns stack traces or internal messages. */
@Catch()
export class ErrorFilter implements ExceptionFilter {
  constructor(private readonly log: Logger) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const req = host.switchToHttp().getRequest<AppRequest>();
    let status = 500;
    let body: Record<string, unknown> = { error: "internal" };
    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const r = exception.getResponse();
      // Only our own bodies ({ error: "snake_case_code", ... }) pass through. Nest's built-in shape
      // ({ message, error: "Bad Request", statusCode }) can quote request content in `message`.
      const own = typeof r === "object" && r !== null && /^[a-z][a-z_]*$/.test(String((r as { error?: unknown }).error ?? ""));
      body = own ? (r as Record<string, unknown>) : { error: defaultCode(status) };
    } else if (isRuleError(exception)) {
      // A business rule enforced in the database (raise ... 'saqrih:<code>'), e.g. the plan's employee limit.
      status = 409;
      body = { error: exception.message.slice("saqrih:".length) };
    } else if (isClientHttpError(exception)) {
      // body-parser errors (oversized body, malformed JSON) are http-errors, not Nest exceptions.
      status = exception.status;
      body = { error: BODY_PARSER_CODES[exception.type ?? ""] ?? defaultCode(status) };
    }
    const level = status >= 500 ? "error" : "info";
    this.log[level]({
      requestId: req.requestId,
      method: req.method,
      route: (req.route as { path?: string } | undefined)?.path ?? "unmatched",
      status,
      err: status >= 500 && exception instanceof Error ? { name: exception.name, message: exception.message } : undefined,
    });
    res.status(status).json({ ...body, requestId: req.requestId });
  }
}

function defaultCode(status: number): string {
  return (
    ({ 400: "bad_request", 401: "unauthenticated", 403: "forbidden", 404: "not_found", 409: "conflict", 413: "payload_too_large", 415: "unsupported_media_type" } as Record<number, string>)[status] ??
    "error"
  );
}

const BODY_PARSER_CODES: Record<string, string> = {
  "entity.too.large": "payload_too_large",
  "entity.parse.failed": "invalid_json",
  "encoding.unsupported": "unsupported_encoding",
  "charset.unsupported": "unsupported_encoding",
};

/** An http-errors client error that is safe to expose (its message is never returned, only a code). */
function isClientHttpError(e: unknown): e is { status: number; type?: string } {
  const x = e as { status?: unknown; expose?: unknown };
  return typeof x?.status === "number" && x.status >= 400 && x.status < 500 && x.expose === true;
}

/** A PostgreSQL error raised by one of our own rules: SQLSTATE P0001 with a message "saqrih:<snake_case_code>". */
function isRuleError(e: unknown): e is { message: string } {
  const x = e as { code?: unknown; message?: unknown };
  return x?.code === "P0001" && typeof x.message === "string" && /^saqrih:[a-z][a-z_]*$/.test(x.message);
}
