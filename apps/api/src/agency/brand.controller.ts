import { BadRequestException, Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, Post, Put, Req, StreamableFile, UnsupportedMediaTypeException, UseGuards, PayloadTooLargeException } from "@nestjs/common";
import { errorResponseSchema } from "@saqrih/validation";
import { z } from "zod";
import { AuditService } from "../audit/audit.service";
import { PermissionGuard, RequirePermission, TenantGuard } from "../auth/guards";
import { DbService } from "../db/db.service";
import { type AppRequest, requireTenant } from "../http/request";
import { parseInput, pathId } from "../http/validate";
import { ApiDoc } from "../openapi/api-doc";
import { sniffAttachmentType } from "../platform/providers";

// M17.3: agency white-label (master prompt §34). Name, colour and logo; Saqrih One stays named as the provider.
const LOGO_MAX = 100 * 1024;
const err = (description: string) => ({ description, schema: errorResponseSchema });
const brandSchema = z.object({ displayName: z.string(), color: z.string(), hasLogo: z.boolean() });
const brandBodySchema = z.object({ displayName: z.string().trim().min(1).max(120), color: z.string().trim().toLowerCase().regex(/^#[0-9a-f]{6}$/) }).strict();

/** WCAG contrast of white text on the colour: buttons and headers use white text on it. */
export function contrastWithWhite(hex: string): number {
  const lin = (v: number) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16) / 255)) as [number, number, number];
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
}

/** The agency sets its own brand. */
@Controller("orgs/:orgId/brand")
@UseGuards(TenantGuard, PermissionGuard)
export class AgencyBrandController {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  @Get()
  @RequirePermission("brand.manage")
  @ApiDoc({ tag: "agency", summary: "The agency's brand (null until set)", responses: { 200: { description: "OK", schema: z.object({ brand: brandSchema.nullable() }) } } })
  async get(@Req() req: AppRequest) {
    const t = requireTenant(req);
    const r = await this.db.run(t, async (c) => (await c.query<{ display_name: string; color: string; has_logo: boolean }>(
      "select display_name, color, logo is not null as has_logo from agency_brand where org_id = $1", [t.orgId])).rows[0]);
    return { brand: r ? { displayName: r.display_name, color: r.color, hasLogo: r.has_logo } : null };
  }

  @Put()
  @HttpCode(200)
  @RequirePermission("brand.manage")
  @ApiDoc({ tag: "agency", summary: "Set the agency's display name and colour (white text must stay readable on it)", body: brandBodySchema, responses: { 200: { description: "OK", schema: z.object({ ok: z.boolean() }) }, 400: err("low_contrast or not_agency") } })
  async put(@Req() req: AppRequest, @Body() body: unknown) {
    const t = requireTenant(req);
    const b = parseInput(brandBodySchema, body);
    if (contrastWithWhite(b.color) < 4.5) throw new BadRequestException({ error: "low_contrast" });
    await this.db.run(t, async (c) => {
      if ((await c.query<{ kind: string }>("select kind from organisation where id = $1", [t.orgId])).rows[0]?.kind !== "agency") throw new BadRequestException({ error: "not_agency" });
      await c.query(
        `insert into agency_brand (org_id, display_name, color) values ($1, $2, $3)
         on conflict (org_id) do update set display_name = excluded.display_name, color = excluded.color, updated_at = now()`, [t.orgId, b.displayName, b.color]);
    });
    await this.audit.record({ actorUserId: t.userId, orgId: t.orgId, action: "agency.brand_update", resourceType: "organisation", resourceId: t.orgId, outcome: "allowed", requestId: t.requestId });
    return { ok: true };
  }

  @Post("logo")
  @HttpCode(200)
  @RequirePermission("brand.manage")
  @ApiDoc({ tag: "agency", summary: "Upload the logo: PNG or JPEG, up to 100 KB, as the raw body. Set the name and colour first", responses: { 200: { description: "OK", schema: z.object({ ok: z.boolean() }) }, 404: err("brand_not_set"), 413: err("payload_too_large"), 415: err("unsupported_file_type") } })
  async logo(@Req() req: AppRequest, @Body() body: unknown) {
    const t = requireTenant(req);
    if (!Buffer.isBuffer(body) || body.length === 0) throw new UnsupportedMediaTypeException({ error: "unsupported_file_type" });
    if (body.length > LOGO_MAX) throw new PayloadTooLargeException({ error: "payload_too_large" });
    const type = sniffAttachmentType(body);
    if (type !== "image/png" && type !== "image/jpeg") throw new UnsupportedMediaTypeException({ error: "unsupported_file_type" });
    const n = await this.db.run(t, async (c) => (await c.query("update agency_brand set logo = $2, logo_type = $3, updated_at = now() where org_id = $1", [t.orgId, body, type])).rowCount);
    if (!n) throw new NotFoundException({ error: "brand_not_set" });
    await this.audit.record({ actorUserId: t.userId, orgId: t.orgId, action: "agency.brand_logo", resourceType: "organisation", resourceId: t.orgId, outcome: "allowed", requestId: t.requestId });
    return { ok: true };
  }

  @Delete("logo")
  @HttpCode(200)
  @RequirePermission("brand.manage")
  @ApiDoc({ tag: "agency", summary: "Remove the logo", responses: { 200: { description: "OK", schema: z.object({ ok: z.boolean() }) } } })
  async removeLogo(@Req() req: AppRequest) {
    const t = requireTenant(req);
    await this.db.run(t, (c) => c.query("update agency_brand set logo = null, logo_type = null, updated_at = now() where org_id = $1", [t.orgId]));
    return { ok: true };
  }
}

/** An agency's brand as its clients (and the agency itself) see it. */
@Controller("orgs/:orgId/agencies/:agencyId/brand")
@UseGuards(TenantGuard, PermissionGuard)
export class AgencyBrandViewController {
  constructor(private readonly db: DbService) {}

  private async load(req: AppRequest, raw: string) {
    const t = requireTenant(req);
    const agency = pathId(raw);
    const r = await this.db.run(t, async (c) => (await c.query<{ display_name: string; color: string; has_logo: boolean; logo: Buffer | null; logo_type: string | null }>(
      "select * from app_agency_brand($1)", [agency])).rows[0]);
    if (!r) throw new NotFoundException({ error: "not_found" });
    return r;
  }

  @Get()
  @RequirePermission("org.read")
  @ApiDoc({ tag: "agency", summary: "An agency's name, colour and whether it has a logo (for its clients)", responses: { 200: { description: "OK", schema: brandSchema }, 404: err("not_found") } })
  async get(@Req() req: AppRequest, @Param("agencyId") raw: string) {
    const r = await this.load(req, raw);
    return { displayName: r.display_name, color: r.color, hasLogo: r.has_logo };
  }

  @Get("logo")
  @RequirePermission("org.read")
  @ApiDoc({ tag: "agency", summary: "An agency's logo image", responses: { 200: { description: "PNG or JPEG" }, 404: err("not_found") } })
  async logo(@Req() req: AppRequest, @Param("agencyId") raw: string) {
    const r = await this.load(req, raw);
    if (!r.logo || !r.logo_type) throw new NotFoundException({ error: "not_found" });
    return new StreamableFile(r.logo, { type: r.logo_type, disposition: `inline; filename="logo.${r.logo_type === "image/png" ? "png" : "jpg"}"` });
  }
}
