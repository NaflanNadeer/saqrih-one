import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Application-level encryption for C4 data (plan: "encrypted at application level, envelope keys per
 * tenant"). Each organisation gets its own keys, derived from the master key with HKDF-SHA256 and the
 * org id as salt, so ciphertext copied between tenants never decrypts. In production the master key
 * comes from the secret store; a KMS-wrapped data key per tenant is the planned next step (ADR-006).
 *
 * Ciphertext layout: [version 0x01][12-byte IV][16-byte GCM tag][ciphertext]. The caller supplies
 * associated data (the row id or storage key), so a ciphertext moved to another row fails to decrypt.
 */
export type KeyPurpose = "doc-number" | "doc-number-index" | "attachment" | "download-link" | "payroll" | "link-code";

const VERSION = 0x01;

export class FieldCrypto {
  private readonly master: Buffer;
  private readonly cache = new Map<string, Buffer>();

  constructor(masterKeyBase64: string) {
    this.master = Buffer.from(masterKeyBase64, "base64");
    if (this.master.length !== 32) throw new Error("master key must be 32 bytes");
  }

  private key(scope: string, purpose: KeyPurpose): Buffer {
    const id = `${scope}:${purpose}`;
    let k = this.cache.get(id);
    if (!k) {
      k = Buffer.from(hkdfSync("sha256", this.master, Buffer.from(scope, "utf8"), `saqrih:${purpose}:v1`, 32));
      this.cache.set(id, k);
    }
    return k;
  }

  encrypt(orgId: string, purpose: KeyPurpose, plaintext: Buffer, aad: string): Buffer {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.key(orgId, purpose), iv);
    c.setAAD(Buffer.from(aad, "utf8"));
    const ct = Buffer.concat([c.update(plaintext), c.final()]);
    return Buffer.concat([Buffer.from([VERSION]), iv, c.getAuthTag(), ct]);
  }

  decrypt(orgId: string, purpose: KeyPurpose, blob: Buffer, aad: string): Buffer {
    if (blob.length < 29 || blob[0] !== VERSION) throw new Error("unsupported ciphertext");
    const d = createDecipheriv("aes-256-gcm", this.key(orgId, purpose), blob.subarray(1, 13));
    d.setAAD(Buffer.from(aad, "utf8"));
    d.setAuthTag(blob.subarray(13, 29));
    return Buffer.concat([d.update(blob.subarray(29)), d.final()]);
  }

  /**
   * Deterministic, keyed (per-tenant) fingerprint of a document number for duplicate detection.
   * Spacing, "-" and "/" are ignored, so "AB-12 345" and "ab12345" collide.
   */
  blindIndex(orgId: string, number: string): Buffer {
    return createHmac("sha256", this.key(orgId, "doc-number-index")).update(normaliseNumber(number)).digest();
  }

  /** Short-lived signed value (download links). Not tenant-scoped: the payload names the org. */
  sign(payload: string): string {
    return createHmac("sha256", this.key("global", "download-link")).update(payload).digest("base64url");
  }

  verify(payload: string, signature: string): boolean {
    const expected = Buffer.from(this.sign(payload));
    const given = Buffer.from(signature);
    return expected.length === given.length && timingSafeEqual(expected, given);
  }
}

export function normaliseNumber(number: string): string {
  return number.toUpperCase().replace(/[\s/-]/g, "");
}

/** Last 4 letters/digits for masked display: "•••• 4567". */
export function last4(number: string): string {
  return normaliseNumber(number).slice(-4);
}
