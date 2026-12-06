import { Body, Controller, Get, HttpCode, NotFoundException, Param, Post, Query, Req, ServiceUnavailableException, UseGuards } from "@nestjs/common";
import { errorResponseSchema } from "@saqrih/validation";
import { v7 as uuidv7 } from "uuid";
import { z } from "zod";
import { AuditService } from "../audit/audit.service";
import { PermissionGuard, Public, RequirePermission, TenantGuard } from "../auth/guards";
import { DbService } from "../db/db.service";
import { type AppRequest, requireTenant } from "../http/request";
import { parseInput, pathId } from "../http/validate";
import { ApiDoc } from "../openapi/api-doc";

const err = (description: string) => ({ description, schema: errorResponseSchema });
const planSchema = z.object({ plan: z.string(), kind: z.enum(["company", "agency"]), employees: z.number().int(), monthly: z.number().int(), annual: z.number().int() });
const leadSchema = z.object({
  kind: z.enum(["demo", "contact"]),
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().email().max(254),
  company: z.string().trim().max(200).optional(),
  employees: z.number().int().min(1).max(100000).optional(),
  message: z.string().trim().max(2000).optional(),
  lang: z.enum(["en", "ar"]).default("en"),
}).strict();
const leadItemSchema = z.object({
  id: z.string().uuid(), kind: z.enum(["demo", "contact"]), name: z.string(), email: z.string(), company: z.string().nullable(), employees: z.number().int().nullable(),
  message: z.string().nullable(), lang: z.string(), createdAt: z.string(), handledAt: z.string().nullable(),
});

/** M17.1: what the public website needs from the API: prices, and its contact form. */
@Controller("public")
export class SiteController {
  constructor(private readonly db: DbService) {}

  /** Prices in dirhams × 100, as billing uses them, so the website never disagrees with the invoices. */
  @Public()
  @Get("plans")
  @ApiDoc({ tag: "site", summary: "Plans and prices, for the public pricing page", responses: { 200: { description: "OK", schema: z.object({ items: z.array(planSchema) }) } } })
  async plans() {
    const rows = await this.db.run({ userId: "", orgId: null }, async (c) =>
      (await c.query<{ plan: string; kind: "company" | "agency"; employees: number; monthly: number; annual: number }>("select plan, kind, employees, monthly, annual from plan_price order by kind, monthly")).rows);
    return { items: rows };
  }

  @Public()
  @Post("contact")
  @HttpCode(200)
  @ApiDoc({ tag: "site", summary: "Contact or demo request from the public website", body: leadSchema, responses: { 200: { description: "OK", schema: z.object({ ok: z.boolean() }) }, 400: err("invalid_body"), 503: err("busy") } })
  async contact(@Body() body: unknown) {
    const l = parseInput(leadSchema, body);
    const r = await this.db.run({ userId: "", orgId: null }, async (c) =>
      (await c.query<{ r: string }>("select app_site_lead($1, $2, $3, $4, $5, $6, $7, $8) as r", [uuidv7(), l.kind, l.name, l.email, l.company ?? null, l.employees ?? null, l.message ?? null, l.lang])).rows[0]!.r);
    if (r === "busy") throw new ServiceUnavailableException({ error: "busy" });
    return { ok: true };
  }
}

/** Saqrih staff follow up the website's messages. */
@Controller("orgs/:orgId/platform/leads")
@UseGuards(TenantGuard, PermissionGuard)
export class PlatformLeadsController {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  @Get()
  @RequirePermission("platform.org.verify")
  @ApiDoc({ tag: "site", summary: "Messages from the website's contact form (open ones unless all=true)", responses: { 200: { description: "OK", schema: z.object({ items: z.array(leadItemSchema) }) } } })
  async list(@Req() req: AppRequest, @Query("all") all?: string) {
    const t = requireTenant(req);
    const rows = await this.db.run(t, async (c) =>
      (await c.query<{ id: string; kind: "demo" | "contact"; name: string; email: string; company: string | null; employees: number | null; message: string | null; lang: string; created_at: Date; handled_at: Date | null }>(
        "select * from app_platform_leads($1)", [all !== "true"])).rows);
    return { items: rows.map((r) => ({ id: r.id, kind: r.kind, name: r.name, email: r.email, company: r.company, employees: r.employees, message: r.message, lang: r.lang, createdAt: r.created_at.toISOString(), handledAt: r.handled_at?.toISOString() ?? null })) };
  }

  @Post(":id/handled")
  @HttpCode(200)
  @RequirePermission("platform.org.verify")
  @ApiDoc({ tag: "site", summary: "Mark a website message as followed up", responses: { 200: { description: "OK", schema: z.object({ ok: z.boolean() }) }, 404: err("not_found") } })
  async handled(@Req() req: AppRequest, @Param("id") raw: string) {
    const t = requireTenant(req);
    const id = pathId(raw);
    const ok = await this.db.run(t, async (c) => (await c.query<{ ok: boolean }>("select app_platform_lead_handled($1) as ok", [id])).rows[0]!.ok);
    if (!ok) throw new NotFoundException({ error: "not_found" });
    await this.audit.record({ actorUserId: t.userId, orgId: t.orgId, action: "platform.lead_handled", resourceType: "site_lead", resourceId: id, outcome: "allowed", requestId: t.requestId });
    return { ok: true };
  }
}
