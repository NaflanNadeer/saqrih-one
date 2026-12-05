import { createHash, randomUUID } from "node:crypto";
import { connect } from "node:net";
import type { AppConfig } from "@saqrih/config";
import { AwsClient } from "aws4fetch";
import { createTransport, type Transporter } from "nodemailer";
import {
  BlobStore,
  CaptureEmailProvider,
  DevEicarScanner,
  type EmailMessage,
  EmailProvider,
  EmailRejected,
  LocalBlobStore,
  MalwareScanner,
  NoBlobStore,
  STORAGE_KEY_PATTERN,
  type ScanVerdict,
} from "./providers";

// M10.1: the production services behind the provider interfaces (ADR-020). Errors carry codes only, never an
// address, a file or a credential.

/** Any S3-compatible private bucket. Blobs arrive already encrypted, and only the server ever talks to the bucket. */
export class S3BlobStore extends BlobStore {
  readonly name = "s3";
  private readonly aws: AwsClient;
  private readonly base: string;

  constructor(o: { endpoint: string; region: string; bucket: string; accessKeyId: string; secretAccessKey: string }) {
    super();
    this.aws = new AwsClient({ accessKeyId: o.accessKeyId, secretAccessKey: o.secretAccessKey, region: o.region, service: "s3", retries: 2 });
    this.base = `${o.endpoint.replace(/\/$/, "")}/${o.bucket}`;
  }

  private url(key: string): string {
    if (!STORAGE_KEY_PATTERN.test(key)) throw new Error("invalid storage key");
    return `${this.base}/${key}`;
  }

  private async call(method: "PUT" | "GET" | "DELETE", key: string, data?: Buffer): Promise<Response> {
    const res = await this.aws.fetch(this.url(key), {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
      headers: { "x-amz-content-sha256": createHash("sha256").update(data ?? "").digest("hex") },
      ...(data ? { body: new Uint8Array(data) } : {}),
    });
    if (!res.ok && !(method === "DELETE" && res.status === 404)) throw new Error(`storage ${method} failed: ${res.status}`);
    return res;
  }

  async put(key: string, data: Buffer): Promise<void> {
    await (await this.call("PUT", key, data)).arrayBuffer();
  }

  async get(key: string): Promise<Buffer> {
    return Buffer.from(await (await this.call("GET", key)).arrayBuffer());
  }

  async delete(key: string): Promise<void> {
    await (await this.call("DELETE", key)).arrayBuffer();
  }

  /** Refuses to start on a bucket that strangers can read, or that does not work. */
  override async verifyPrivate(): Promise<void> {
    const key = `org/00000000-0000-0000-0000-000000000000/att/${randomUUID()}`;
    await this.put(key, Buffer.from("privacy probe"));
    try {
      for (const url of [this.url(key), `${this.base}?list-type=2`]) {
        const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(10_000) });
        await res.arrayBuffer();
        if (res.status < 400) throw new Error("the storage bucket is publicly readable");
      }
    } finally {
      await this.delete(key);
    }
  }
}

/** ClamAV's clamd over TCP (INSTREAM). Anything except a clear verdict is an error, so the file stays quarantined. */
export class ClamAvScanner extends MalwareScanner {
  readonly name = "clamav";
  constructor(private readonly host: string, private readonly port: number, private readonly timeoutMs = 60_000) {
    super();
  }

  scan(data: Buffer): Promise<ScanVerdict> {
    return new Promise((resolve, reject) => {
      const socket = connect({ host: this.host, port: this.port });
      const fail = () => {
        clearTimeout(timer);
        socket.destroy();
        reject(new Error("malware scanner unavailable"));
      };
      const timer = setTimeout(fail, this.timeoutMs);
      let reply = "";
      socket.on("connect", () => {
        socket.write("zINSTREAM\0");
        for (let i = 0; i < data.length; i += 65_536) {
          const chunk = data.subarray(i, i + 65_536);
          const size = Buffer.alloc(4);
          size.writeUInt32BE(chunk.length);
          socket.write(size);
          socket.write(chunk);
        }
        socket.write(Buffer.alloc(4));
      });
      socket.on("data", (d) => {
        reply += d.toString("latin1");
        if (!reply.includes("\0")) return;
        if (reply === "stream: OK\0") resolve("clean");
        else if (/^stream: [^\0]+ FOUND\0$/.test(reply)) resolve("infected");
        else return fail();
        clearTimeout(timer);
        socket.destroy();
      });
      socket.on("error", fail);
      socket.on("end", fail); // no effect after a verdict
    });
  }
}

export class SmtpEmailProvider extends EmailProvider {
  readonly name = "smtp";
  private readonly transport: Transporter;
  private readonly domain: string;

  constructor(private readonly o: { host: string; port: number; security: "starttls" | "tls" | "none"; from: string; user?: string; password?: string; timeoutMs?: number }) {
    super();
    const timeout = o.timeoutMs ?? 20_000;
    this.domain = o.from.replace(/^.*@|>$/g, "");
    this.transport = createTransport({
      host: o.host,
      port: o.port,
      secure: o.security === "tls",
      requireTLS: o.security === "starttls",
      ignoreTLS: o.security === "none",
      ...(o.user ? { auth: { user: o.user, pass: o.password ?? "" } } : {}),
      connectionTimeout: timeout,
      greetingTimeout: timeout,
      socketTimeout: timeout,
      logger: false,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
  }

  async send(m: EmailMessage) {
    try {
      // The same id on every retry, so a mail system that already has the message can drop the second copy.
      const messageId = `<${m.id ?? randomUUID()}@${this.domain}>`;
      await this.transport.sendMail({ from: this.o.from, to: { name: "", address: m.to }, subject: m.subject, text: m.text, messageId, headers: { "Auto-Submitted": "auto-generated" } });
      return { id: messageId, status: "accepted" as const };
    } catch (e) {
      const { responseCode, code } = e as { responseCode?: number; code?: string };
      // 5xx for this recipient or message is final. A login or connection problem is ours, and is retried.
      if (responseCode && responseCode >= 500 && (code === "EENVELOPE" || code === "EMESSAGE")) throw new EmailRejected();
      throw new Error("email provider unavailable");
    }
  }
}

// The config has already checked that each driver's settings are present.
export const blobStoreFrom = (c: AppConfig): BlobStore =>
  c.STORAGE_DRIVER === "s3"
    ? new S3BlobStore({ endpoint: c.S3_ENDPOINT!, region: c.S3_REGION, bucket: c.S3_BUCKET!, accessKeyId: c.S3_ACCESS_KEY_ID!, secretAccessKey: c.S3_SECRET_ACCESS_KEY! })
    : c.STORAGE_DRIVER === "none"
      ? new NoBlobStore()
      : new LocalBlobStore(c.STORAGE_DIR!);

export const scannerFrom = (c: AppConfig): MalwareScanner => (c.SCANNER === "clamav" ? new ClamAvScanner(c.CLAMAV_HOST!, c.CLAMAV_PORT) : new DevEicarScanner());

export const emailFrom = (c: AppConfig): EmailProvider =>
  c.EMAIL_DRIVER === "smtp"
    ? new SmtpEmailProvider({ host: c.SMTP_HOST!, port: c.SMTP_PORT, security: c.SMTP_SECURITY, from: c.SMTP_FROM!, user: c.SMTP_USER, password: c.SMTP_PASSWORD })
    : new CaptureEmailProvider();
