import { z } from "zod";

const base64Key = z
  .string()
  .refine((v) => Buffer.from(v, "base64").length === 32, "must be 32 bytes, base64-encoded (openssl rand -base64 32)");

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().positive().default(3000),
    /** The address the API listens on. 0.0.0.0 only inside a container behind a reverse proxy. */
    HOST: z.union([z.ipv4(), z.ipv6()]).default("127.0.0.1"),
    DATABASE_APP_URL: z.string().url(),
    DEV_AUTH_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((v) => v === "true"),
    DEV_AUTH_SECRET: z.string().min(32).optional(),
    /** M9.1: any standard OpenID Connect provider (ADR-019). Exactly the `issuer` in its discovery document. */
    OIDC_ISSUER: z.string().url().optional(),
    OIDC_CLIENT_ID: z.string().min(1).optional(),
    /** The mobile app's own public client. Unset: sign-in from the app is refused. */
    OIDC_MOBILE_CLIENT_ID: z.string().min(1).optional(),
    /** Comma-separated `acr` values that mean MFA, if the provider does not send amr "mfa". */
    OIDC_MFA_ACR: z.string().default("").transform((v) => v.split(",").map((x) => x.trim()).filter(Boolean)),
    /** M9.3, worker only: the secret of Keycloak's `saqrih-invites` client. Without it invitations are not emailed. */
    KEYCLOAK_INVITE_SECRET: z.string().min(1).optional(),
    /** A payment gateway's webhook signing secret (M15.1). Unset: no webhook. */
    PAYMENT_WEBHOOK_SECRET: z.string().min(32).optional(),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
    // M3: documents, files, reminders
    /** Master key for application-level encryption (document numbers, attachments, download links). */
    DOCUMENT_MASTER_KEY: base64Key,
    /** "local" = encrypted blobs in STORAGE_DIR (development only). "s3" = any S3-compatible private bucket (ADR-020).
     * "none" = no file uploads at all (they are refused), for a first deployment without a bucket or a scanner. */
    STORAGE_DRIVER: z.enum(["local", "s3", "none"]).default("local"),
    STORAGE_DIR: z.string().min(1).optional(),
    S3_ENDPOINT: z.string().url().optional(),
    S3_REGION: z.string().min(1).default("us-east-1"),
    S3_BUCKET: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/).optional(),
    S3_ACCESS_KEY_ID: z.string().min(1).optional(),
    S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
    /** "dev-eicar" detects only the EICAR test file. Production requires "clamav" (ADR-020). */
    SCANNER: z.enum(["dev-eicar", "clamav"]).default("dev-eicar"),
    /** "capture" records messages and never sends them. Production requires "smtp" (ADR-020). */
    EMAIL_DRIVER: z.enum(["capture", "smtp"]).default("capture"),
    /** clamd has no encryption or login: same machine or private network only. */
    CLAMAV_HOST: z.string().min(1).optional(),
    CLAMAV_PORT: z.coerce.number().int().positive().default(3310),
    SMTP_HOST: z.string().min(1).optional(),
    SMTP_PORT: z.coerce.number().int().positive().default(587),
    SMTP_SECURITY: z.enum(["starttls", "tls", "none"]).default("starttls"),
    /** An address, or "Name <address>". */
    SMTP_FROM: z.string().regex(/^[^\r\n<>]*<?[^\s@<>]+@[^\s@<>]+>?$/).optional(),
    SMTP_USER: z.string().min(1).optional(),
    SMTP_PASSWORD: z.string().min(1).optional(),
    /** The worker's own role (saqrih_worker): the only one allowed to claim work across tenants. */
    DATABASE_WORKER_URL: z.string().url().optional(),
    WORKER_POLL_MS: z.coerce.number().int().min(200).max(60_000).default(2_000),
    /** "roles" (default): admins and Saqrih staff must sign in with two-step verification. "off": the owner's choice to allow sign-in without it. */
    MFA_REQUIRED: z.enum(["roles", "off"]).default("roles"),
    /** The web app's public address, for links in emails. On Vercel it defaults to the production domain. */
    WEB_PUBLIC_URL: z.string().url().optional(),
    /** Vercel's scheduler sends it; the scheduled worker run (POST /internal/worker/run) is refused without it. */
    CRON_SECRET: z.string().min(32).optional(),
  })
  .superRefine((env, ctx) => {
    const need = (why: string, ...keys: (keyof typeof env)[]) => {
      for (const k of keys) if (!env[k]) ctx.addIssue({ code: "custom", message: `${k} is required when ${why}` });
    };
    if (env.STORAGE_DRIVER === "s3") need("STORAGE_DRIVER=s3", "S3_ENDPOINT", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY");
    else if (env.STORAGE_DRIVER === "local") need("STORAGE_DRIVER=local", "STORAGE_DIR");
    if (env.SCANNER === "clamav") need("SCANNER=clamav", "CLAMAV_HOST");
    if (env.EMAIL_DRIVER === "smtp") need("EMAIL_DRIVER=smtp", "SMTP_HOST", "SMTP_FROM");
    if (!env.SMTP_USER !== !env.SMTP_PASSWORD) ctx.addIssue({ code: "custom", message: "SMTP_USER and SMTP_PASSWORD go together" });
    if (!env.OIDC_ISSUER !== !env.OIDC_CLIENT_ID) ctx.addIssue({ code: "custom", message: "OIDC_ISSUER and OIDC_CLIENT_ID go together" });
    if (env.KEYCLOAK_INVITE_SECRET && !/\/realms\/[^/]+$/.test(env.OIDC_ISSUER ?? "")) {
      ctx.addIssue({ code: "custom", message: "KEYCLOAK_INVITE_SECRET needs a Keycloak OIDC_ISSUER (…/realms/<name>)" });
    }
    if (env.OIDC_ISSUER && env.DEV_AUTH_ENABLED) ctx.addIssue({ code: "custom", message: "OIDC_ISSUER and DEV_AUTH_ENABLED cannot both be on" });
    if (env.OIDC_ISSUER && !env.OIDC_ISSUER.startsWith("https://") && (env.NODE_ENV === "production" || !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(env.OIDC_ISSUER))) {
      ctx.addIssue({ code: "custom", message: "OIDC_ISSUER must use https" });
    }
    if (env.NODE_ENV === "production" && env.DEV_AUTH_ENABLED) {
      ctx.addIssue({ code: "custom", message: "DEV_AUTH_ENABLED must be false in production" });
    }
    if (env.DEV_AUTH_ENABLED && !env.DEV_AUTH_SECRET) {
      ctx.addIssue({ code: "custom", message: "DEV_AUTH_SECRET is required when DEV_AUTH_ENABLED=true" });
    }
    if (env.NODE_ENV === "production") {
      if (env.STORAGE_DRIVER === "local") ctx.addIssue({ code: "custom", message: "STORAGE_DRIVER=local is refused in production" });
      // With no storage nothing is ever uploaded, so there is nothing to scan.
      if (env.SCANNER === "dev-eicar" && env.STORAGE_DRIVER !== "none") ctx.addIssue({ code: "custom", message: "SCANNER=dev-eicar is refused in production" });
      if (env.EMAIL_DRIVER === "capture") ctx.addIssue({ code: "custom", message: "EMAIL_DRIVER=capture is refused in production" });
      need("NODE_ENV=production", "OIDC_ISSUER");
      if (env.S3_ENDPOINT && !env.S3_ENDPOINT.startsWith("https://")) ctx.addIssue({ code: "custom", message: "S3_ENDPOINT must use https in production" });
      if (env.SMTP_SECURITY === "none") ctx.addIssue({ code: "custom", message: "SMTP_SECURITY=none is refused in production" });
      // The published development values from .env.example.
      if (Buffer.from(env.DOCUMENT_MASTER_KEY, "base64").toString("latin1").startsWith("dev-only")) ctx.addIssue({ code: "custom", message: "DOCUMENT_MASTER_KEY is the development key" });
      if (/dev-(app|worker|owner)-pw/.test(`${env.DATABASE_APP_URL} ${env.DATABASE_WORKER_URL ?? ""}`)) ctx.addIssue({ code: "custom", message: "a database URL uses a development password" });
    }
  });

export type AppConfig = z.infer<typeof envSchema>;

/**
 * Values a host already provides, so they need not be typed in twice. Neon (the Vercel integration) gives
 * DATABASE_URL as its owner role; the app and worker connect as their own roles (ADR-005) on the same host,
 * with the passwords in DB_APP_PASSWORD and DB_WORKER_PASSWORD (scripts/vercel-setup.mjs creates the roles).
 * Anything set explicitly wins.
 */
export function withDerived(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out = { ...env };
  const asRole = (role: string, password: string | undefined) => {
    if (!env.DATABASE_URL || !password) return undefined;
    const u = new URL(env.DATABASE_URL);
    u.username = role;
    u.password = password;
    // pg already treats "require" as full verification; saying so silences its warning on every cold start.
    if (u.searchParams.get("sslmode") === "require") u.searchParams.set("sslmode", "verify-full");
    return u.toString();
  };
  out.DATABASE_APP_URL ??= asRole("saqrih_app", env.DB_APP_PASSWORD);
  out.DATABASE_WORKER_URL ??= asRole("saqrih_worker", env.DB_WORKER_PASSWORD);
  if (!out.WEB_PUBLIC_URL && env.VERCEL_PROJECT_PRODUCTION_URL) out.WEB_PUBLIC_URL = `https://${env.VERCEL_PROJECT_PRODUCTION_URL}`;
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return out;
}

/** Parses and validates environment variables. Throws with field names only, never values. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(withDerived(env));
  if (!parsed.success) {
    const fields = parsed.error.issues.map((i) => `${i.path.join(".") || "env"}: ${i.message}`).join("; ");
    throw new Error(`Invalid configuration: ${fields}`);
  }
  return parsed.data;
}
