import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { randomBytes } from "node:crypto";

// ---------------------------------------------------------------------------
// Blob storage. Blobs are already encrypted by the caller (FieldCrypto); storage never sees plaintext.
// ---------------------------------------------------------------------------
export abstract class BlobStore {
  abstract readonly name: string;
  abstract put(key: string, data: Buffer): Promise<void>;
  abstract get(key: string): Promise<Buffer>;
  abstract delete(key: string): Promise<void>;
  /** Called once at startup. Throws when stored files could be read by strangers. */
  async verifyPrivate(): Promise<void> {}
}

/** STORAGE_DRIVER=none: no files are kept, so uploads are refused before anything is read (uploads_disabled). */
export class NoBlobStore extends BlobStore {
  readonly name = "none";
  put(): Promise<void> {
    return Promise.reject(new Error("uploads are disabled (STORAGE_DRIVER=none)"));
  }
  get(): Promise<Buffer> {
    return Promise.reject(new Error("uploads are disabled (STORAGE_DRIVER=none)"));
  }
  delete(): Promise<void> {
    return Promise.resolve();
  }
}

/** Keys are made by the server only: no file names, no dots, nothing to traverse. */
export const STORAGE_KEY_PATTERN = /^org\/[0-9a-f-]{36}\/att\/[0-9a-f-]{36}$/;

/** DEVELOPMENT ONLY: files in a private local directory. Refused in production by config (ADR-006). */
export class LocalBlobStore extends BlobStore {
  readonly name = "local";
  private readonly root: string;

  constructor(dir: string) {
    super();
    this.root = resolve(dir);
  }

  private path(key: string): string {
    if (!STORAGE_KEY_PATTERN.test(key)) throw new Error("invalid storage key");
    const p = resolve(join(this.root, ...key.split("/")));
    if (!p.startsWith(this.root + sep)) throw new Error("storage key escapes the storage root");
    return p;
  }

  async put(key: string, data: Buffer): Promise<void> {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    const tmp = `${p}.${randomBytes(6).toString("hex")}.tmp`;
    await writeFile(tmp, data, { flag: "wx", mode: 0o600 });
    await rename(tmp, p);
  }

  get(key: string): Promise<Buffer> {
    return readFile(this.path(key));
  }

  async delete(key: string): Promise<void> {
    await rm(this.path(key), { force: true });
  }
}

// ---------------------------------------------------------------------------
// Malware scanning. Files stay quarantined (not downloadable) until a scanner reports them clean.
// ---------------------------------------------------------------------------
export type ScanVerdict = "clean" | "infected";

export abstract class MalwareScanner {
  abstract readonly name: string;
  abstract scan(data: Buffer): Promise<ScanVerdict>;
}

/** The standard anti-malware test file (not malware). https://www.eicar.org/download-anti-malware-testfile/ */
// Assembled at runtime so no source or build file contains the contiguous test string (local antivirus
// would otherwise quarantine them). Stored blobs are encrypted, so they never contain it either.
export const EICAR = ["X5O!P%@AP[4\\PZX54(P^)7CC)7}$", "EICAR-STANDARD-", "ANTIVIRUS-TEST-FILE!$H+H*"].join("");

/**
 * DEVELOPMENT ONLY. Detects the EICAR test string and nothing else: it exists so the quarantine and
 * release paths can be tested end to end. Refused in production by config; ClamAV replaces it (ADR-020).
 */
export class DevEicarScanner extends MalwareScanner {
  readonly name = "dev-eicar";
  async scan(data: Buffer): Promise<ScanVerdict> {
    return data.includes(EICAR) ? "infected" : "clean";
  }
}

// ---------------------------------------------------------------------------
// Email. "accepted" means the mail system took the message, not that it was delivered.
// ---------------------------------------------------------------------------
export interface EmailMessage {
  /** Stable across retries: becomes the Message-ID. */
  id?: string;
  to: string;
  subject: string;
  text: string;
}

/** The mail system refused this recipient or message for good: retrying cannot help. */
export class EmailRejected extends Error {}

export abstract class EmailProvider {
  abstract readonly name: string;
  /** Returns the provider's message id and whether it was "captured" (not sent) or "accepted". */
  abstract send(m: EmailMessage): Promise<{ id: string; status: "captured" | "accepted" }>;
}

/** DEVELOPMENT ONLY. Keeps messages in memory and sends nothing. Refused in production by config. */
export class CaptureEmailProvider extends EmailProvider {
  readonly name = "capture";
  readonly captured: (EmailMessage & { id: string })[] = [];
  async send(m: EmailMessage) {
    const id = `capture-${randomBytes(8).toString("hex")}`;
    this.captured.push({ ...m, id });
    if (this.captured.length > 1000) this.captured.shift();
    return { id, status: "captured" as const };
  }
}

/** Identifies a file's real type from its first bytes. The declared Content-Type is never trusted. */
export function sniffAttachmentType(buf: Buffer): "application/pdf" | "image/jpeg" | "image/png" | null {
  if (buf.length >= 5 && buf.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  return null;
}
