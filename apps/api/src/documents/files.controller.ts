import { createHash } from "node:crypto";
import { MfaPolicy } from "../auth/mfa-policy";
import { Controller, GoneException, Get, NotFoundException, Param, Req, StreamableFile, UnauthorizedException } from "@nestjs/common";
import { errorResponseSchema } from "@saqrih/validation";
import { z } from "zod";
import { AuditService } from "../audit/audit.service";
import { AuthOnly, loadMembership } from "../auth/guards";
import { DbService } from "../db/db.service";
import { type AppRequest, requireAuth } from "../http/request";
import { ApiDoc } from "../openapi/api-doc";
import { FieldCrypto } from "../platform/crypto";
import { BlobStore } from "../platform/providers";

const tokenPayload = z.object({ a: z.string().uuid(), o: z.string().uuid(), u: z.string().uuid(), e: z.number().int() }).strict();
const EXT: Record<string, string> = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png" };

/**
 * Downloads through a short-lived signed link (threat T3). The link alone is not enough:
 *  - it needs the bearer token of the same user it was issued to;
 *  - membership, MFA and document.file.read are re-checked live, so revoking access works mid-link;
 *  - the file must still be scanned clean, and its SHA-256 must match what was uploaded.
 * Every failure except expiry is a 404, so a leaked link reveals nothing.
 */
@Controller("files")
export class FilesController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly crypto: FieldCrypto,
    private readonly store: BlobStore,
    private readonly mfa: MfaPolicy,
  ) {}

  @Get(":token")
  @AuthOnly()
  @ApiDoc({
    tag: "documents",
    summary: "Download an attachment through a link from …/download-link",
    responses: {
      200: { description: "The file (Content-Disposition: attachment)", contentType: "application/octet-stream" },
      404: { description: "Invalid link, other user, no longer permitted, or not clean", schema: errorResponseSchema },
      410: { description: "link_expired", schema: errorResponseSchema },
    },
  })
  async download(@Req() req: AppRequest, @Param("token") token: string) {
    const auth = requireAuth(req);
    const notFound = () => new NotFoundException({ error: "not_found" });
    const [payload, sig, extra] = String(token).split(".");
    if (!payload || !sig || extra !== undefined || !this.crypto.verify(payload, sig)) throw notFound();
    let claims: z.infer<typeof tokenPayload>;
    try {
      claims = tokenPayload.parse(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")));
    } catch {
      throw notFound();
    }
    if (claims.u !== auth.userId) throw notFound();
    if (claims.e * 1000 < Date.now()) throw new GoneException({ error: "link_expired" });

    const m = await loadMembership(this.db, auth.userId, claims.o);
    if (!m || !m.permissions.includes("document.file.read")) throw notFound();
    if (this.mfa.enforced && m.mfa_required && !auth.mfa) throw new UnauthorizedException({ error: "mfa_required" });

    const att = await this.db.run({ userId: auth.userId, orgId: claims.o }, async (c) =>
      (
        await c.query<{ storage_key: string; content_type: string; sha256: Buffer; scan_status: string }>(
          "select storage_key, content_type, sha256, scan_status from attachment where org_id = $1 and id = $2",
          [claims.o, claims.a],
        )
      ).rows[0],
    );
    if (!att || att.scan_status !== "clean") throw notFound();
    const data = this.crypto.decrypt(claims.o, "attachment", await this.store.get(att.storage_key), att.storage_key);
    if (!createHash("sha256").update(data).digest().equals(att.sha256)) throw new Error("attachment integrity check failed");

    await this.audit.record({
      actorUserId: auth.userId, orgId: claims.o, action: "attachment.download", resourceType: "attachment",
      resourceId: claims.a, outcome: "allowed", requestId: req.requestId,
    });
    // The stored file name is not echoed into a header; a fixed safe name avoids header injection.
    return new StreamableFile(data, { type: att.content_type, disposition: `attachment; filename="document.${EXT[att.content_type] ?? "bin"}"` });
  }
}
