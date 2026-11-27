import "reflect-metadata";
import { type DynamicModule, type INestApplication, MiddlewareConsumer, Module, NestModule } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, NestFactory } from "@nestjs/core";
import type { AppConfig } from "@saqrih/config";
import type { Logger } from "pino";
import { AuditService } from "./audit/audit.service";
import { DelegationGuard } from "./auth/delegation.guard";
import { AuthGuard, PermissionGuard, TenantGuard } from "./auth/guards";
import { DevTokenVerifier, TokenVerifier } from "./auth/token";
import { DevAuthController } from "./controllers";
import { DbService } from "./db/db.service";
import { AccessLogInterceptor, ErrorFilter, RequestIdMiddleware } from "./http/infrastructure";
import { ATTACHMENT_MAX_BYTES } from "@saqrih/types";
import { ATTACHMENT_CONTENT_TYPES } from "./documents/documents.controller";
import { IMPORT_CONTENT_TYPES } from "./imports/imports.controller";
import { FieldCrypto } from "./platform/crypto";
import { BlobStore, LocalBlobStore } from "./platform/providers";
import { FEATURE_CONTROLLERS, OpenApiController } from "./routes";

export const LOGGER = "PINO_LOGGER";

function buildModule(config: AppConfig, log: Logger): DynamicModule {
  const devAuth = config.DEV_AUTH_ENABLED && config.NODE_ENV !== "production";
  const verifier = devAuth ? new DevTokenVerifier(config.DEV_AUTH_SECRET as string) : null;
  if (!verifier) {
    // ADR-004: production identity provider not chosen yet. Refuse to start without one.
    throw new Error("No token verifier configured. Enable DEV_AUTH for local use; production auth is pending ADR-004.");
  }

  @Module({})
  class RootModule implements NestModule {
    configure(consumer: MiddlewareConsumer): void {
      consumer.apply(RequestIdMiddleware).forRoutes("*");
    }
  }

  return {
    module: RootModule,
    controllers: [...FEATURE_CONTROLLERS, OpenApiController, ...(devAuth ? [DevAuthController] : [])],
    providers: [
      { provide: DbService, useFactory: () => new DbService(config.DATABASE_APP_URL) },
      { provide: TokenVerifier, useValue: verifier },
      { provide: DevTokenVerifier, useValue: verifier },
      { provide: LOGGER, useValue: log },
      { provide: FieldCrypto, useValue: new FieldCrypto(config.DOCUMENT_MASTER_KEY) },
      // Only the local driver exists in M3 and config refuses it in production (ADR-006).
      { provide: BlobStore, useValue: new LocalBlobStore(config.STORAGE_DIR) },
      AuditService,
      TenantGuard,
      PermissionGuard,
      DelegationGuard,
      { provide: APP_GUARD, useClass: AuthGuard },
      { provide: APP_INTERCEPTOR, useFactory: () => new AccessLogInterceptor(log) },
      { provide: APP_FILTER, useFactory: () => new ErrorFilter(log) },
    ],
  };
}

export async function createApp(config: AppConfig, log: Logger): Promise<INestApplication> {
  const app = await NestFactory.create<NestExpressApplication>(buildModule(config, log), { logger: false, bodyParser: true });
  // Spreadsheet and attachment uploads arrive as the raw body; each route enforces its own size limit
  // (imports 5 MB, attachments 10 MB). JSON bodies keep the default 100 kB limit.
  app.useBodyParser("raw", { type: [...new Set([...IMPORT_CONTENT_TYPES, ...ATTACHMENT_CONTENT_TYPES])], limit: ATTACHMENT_MAX_BYTES });
  app.getHttpAdapter().getInstance().disable("x-powered-by");
  app.use((_req: unknown, res: { setHeader: (k: string, v: string) => void }, next: () => void) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  app.enableShutdownHooks();
  return app;
}
