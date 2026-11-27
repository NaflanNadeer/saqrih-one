import { z } from "zod";

const base64Key = z
  .string()
  .refine((v) => Buffer.from(v, "base64").length === 32, "must be 32 bytes, base64-encoded (openssl rand -base64 32)");

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().positive().default(3000),
    DATABASE_APP_URL: z.string().url(),
    DEV_AUTH_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((v) => v === "true"),
    DEV_AUTH_SECRET: z.string().min(32).optional(),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
    // M3: documents, files, reminders
    /** Master key for application-level encryption (document numbers, attachments, download links). */
    DOCUMENT_MASTER_KEY: base64Key,
    /** "local" = encrypted blobs in STORAGE_DIR (development only). S3-compatible storage arrives with ADR-006. */
    STORAGE_DRIVER: z.enum(["local"]).default("local"),
    STORAGE_DIR: z.string().min(1),
    /** "dev-eicar" detects only the EICAR test file. Production requires a real scanner (ClamAV, ADR-006). */
    SCANNER: z.enum(["dev-eicar"]).default("dev-eicar"),
    /** "capture" records messages and never sends them. Production requires a real provider (ADR-009). */
    EMAIL_DRIVER: z.enum(["capture"]).default("capture"),
    /** The worker's own role (saqrih_worker): the only one allowed to claim work across tenants. */
    DATABASE_WORKER_URL: z.string().url().optional(),
    WORKER_POLL_MS: z.coerce.number().int().min(200).max(60_000).default(2_000),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === "production" && env.DEV_AUTH_ENABLED) {
      ctx.addIssue({ code: "custom", message: "DEV_AUTH_ENABLED must be false in production" });
    }
    if (env.DEV_AUTH_ENABLED && !env.DEV_AUTH_SECRET) {
      ctx.addIssue({ code: "custom", message: "DEV_AUTH_SECRET is required when DEV_AUTH_ENABLED=true" });
    }
    if (env.NODE_ENV === "production") {
      if (env.STORAGE_DRIVER === "local") ctx.addIssue({ code: "custom", message: "STORAGE_DRIVER=local is refused in production" });
      if (env.SCANNER === "dev-eicar") ctx.addIssue({ code: "custom", message: "SCANNER=dev-eicar is refused in production" });
      if (env.EMAIL_DRIVER === "capture") ctx.addIssue({ code: "custom", message: "EMAIL_DRIVER=capture is refused in production" });
    }
  });

export type AppConfig = z.infer<typeof envSchema>;

/** Parses and validates environment variables. Throws with field names only, never values. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((i) => `${i.path.join(".") || "env"}: ${i.message}`).join("; ");
    throw new Error(`Invalid configuration: ${fields}`);
  }
  return parsed.data;
}
