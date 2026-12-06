import { PaymentWebhookSecret } from "./billing/billing.controller";
import "reflect-metadata";
import { type DynamicModule, type INestApplication, MiddlewareConsumer, Module, NestModule } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, NestFactory } from "@nestjs/core";
import type { AppConfig } from "@saqrih/config";
import type { Logger } from "pino";
import { AuditService } from "./audit/audit.service";
import { DelegationGuard } from "./auth/delegation.guard";
import { AuthGuard, PermissionGuard, TenantGuard } from "./auth/guards";
import { OidcProvider, SessionVerifier } from "./auth/oidc";
import { OidcSettings } from "./auth/session.controller";
import { DevTokenVerifier, TokenVerifier } from "./auth/token";
import { DevAuthController } from "./controllers";
import { DbService } from "./db/db.service";
import { AccessLogInterceptor, ErrorFilter, RequestIdMiddleware } from "./http/infrastructure";
import { ATTACHMENT_MAX_BYTES } from "@saqrih/types";
import { ATTACHMENT_CONTENT_TYPES } from "./documents/documents.controller";
import { IMPORT_CONTENT_TYPES } from "./imports/imports.controller";
import { FieldCrypto } from "./platform/crypto";
import { BlobStore } from "./platform/providers";
import { blobStoreFrom } from "./platform/services";
import { WpsExports } from "./payroll/payroll.controller";
import { FEATURE_CONTROLLERS, OpenApiController } from "./routes";
import { ScheduledWorker } from "./worker/run.controller";
import { MfaPolicy } from "./auth/mfa-policy";

export const LOGGER = "PINO_LOGGER";

function buildModule(config: AppConfig, log: Logger): DynamicModule {
  const devAuth = config.DEV_AUTH_ENABLED && config.NODE_ENV !== "production";
  const devVerifier = devAuth ? new DevTokenVerifier(config.DEV_AUTH_SECRET as string) : null;
  const oidc = config.OIDC_ISSUER && config.OIDC_CLIENT_ID ? new OidcProvider(config.OIDC_ISSUER, [config.OIDC_CLIENT_ID, ...(config.OIDC_MOBILE_CLIENT_ID ? [config.OIDC_MOBILE_CLIENT_ID] : [])], config.OIDC_MFA_ACR) : null;
  if (!devVerifier && !oidc) {
    throw new Error("No sign-in configured. Set OIDC_ISSUER and OIDC_CLIENT_ID, or enable DEV_AUTH for local use.");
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
      { provide: TokenVerifier, useFactory: (db: DbService) => devVerifier ?? new SessionVerifier(db), inject: [DbService] },
      ...(devVerifier ? [{ provide: DevTokenVerifier, useValue: devVerifier }] : []),
      { provide: OidcSettings, useValue: new OidcSettings(oidc) },
      { provide: LOGGER, useValue: log },
      { provide: FieldCrypto, useValue: new FieldCrypto(config.DOCUMENT_MASTER_KEY) },
      { provide: BlobStore, useValue: blobStoreFrom(config) },
      // No bank has accepted a test file yet, so production cannot download one (ADR-021).
      { provide: WpsExports, useValue: new WpsExports(config.NODE_ENV !== "production") },
      // A payment gateway's webhook exists only once its secret is configured (M15.1).
      { provide: ScheduledWorker, useValue: new ScheduledWorker(config) },
      { provide: MfaPolicy, useValue: new MfaPolicy(config.MFA_REQUIRED !== "off") },
      { provide: PaymentWebhookSecret, useValue: new PaymentWebhookSecret(config.PAYMENT_WEBHOOK_SECRET ?? null) },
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
  const app = await NestFactory.create<NestExpressApplication>(buildModule(config, log), { logger: false, bodyParser: true, rawBody: true });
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
