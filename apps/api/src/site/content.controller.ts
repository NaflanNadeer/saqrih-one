import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, NotFoundException, Param, Post, Put, Query, Req, UseGuards } from "@nestjs/common";
import { errorResponseSchema } from "@saqrih/validation";
import { v7 as uuidv7 } from "uuid";
import { z } from "zod";
import { AuditService } from "../audit/audit.service";
import { PermissionGuard, Public, RequirePermission, TenantGuard } from "../auth/guards";
import { DbService } from "../db/db.service";
import { type AppRequest, requireTenant } from "../http/request";
import { parseInput, pathId } from "../http/validate";
import { ApiDoc } from "../openapi/api-doc";

// M17.4: content management (master prompt §49).
const KINDS = ["help", "faq", "guide", "update"] as const;
const err = (description: string) => ({ description, schema: errorResponseSchema });
const kindSchema = z.enum(KINDS);
const langSchema = z.enum(["en", "ar"]);
const listItem = z.object({ kind: kindSchema, slug: z.string(), lang: langSchema, title: z.string(), summary: z.string(), publishedAt: z.string().nullable() });
const fullItem = listItem.extend({ body: z.string(), sources: z.string(), updatedAt: z.string() });
const staffItem = fullItem.extend({ id: z.string().uuid(), status: z.enum(["draft", "in_review", "published", "archived"]), version: z.number().int() });
const saveSchema = z.object({
  kind: kindSchema, slug: z.string().trim().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(80), lang: langSchema,
  title: z.string().trim().min(1).max(200), summary: z.string().trim().max(400).default(""), body: z.string().max(50000).default(""),
  sources: z.string().max(2000).default(""), version: z.number().int().min(0).default(0),
}).strict();
const moveSchema = z.object({ action: z.enum(["submit", "publish", "archive", "restore"]) }).strict();

interface Row { id: string; kind: (typeof KINDS)[number]; slug: string; lang: "en" | "ar"; title: string; summary: string; body: string; sources: string; status: "draft" | "in_review" | "published" | "archived"; version: number; published_at: Date | null; updated_at: Date }
const pub = (r: Row) => ({ kind: r.kind, slug: r.slug, lang: r.lang, title: r.title, summary: r.summary, publishedAt: r.published_at?.toISOString() ?? null });
const full = (r: Row) => ({ ...pub(r), body: r.body, sources: r.sources, updatedAt: r.updated_at.toISOString() });

/** Published help, FAQs, guides and product updates, for the public website. */
@Controller("public/content")
export class PublicContentController {
  constructor(private readonly db: DbService) {}

  @Public()
  @Get()
  @ApiDoc({ tag: "site", summary: "Published content of one kind, in one language", responses: { 200: { description: "OK", schema: z.object({ items: z.array(listItem) }) } } })
  async list(@Query("kind") kind: string, @Query("lang") lang?: string) {
    const k = kindSchema.safeParse(kind);
    if (!k.success) throw new BadRequestException({ error: "invalid_kind" });
    const l = lang === "ar" ? "ar" : "en";
    const rows = await this.db.run({ userId: "", orgId: null }, async (c) =>
      (await c.query<Row>("select * from content_item where status = 'published' and kind = $1 and lang = $2 order by published_at desc limit 200", [k.data, l])).rows);
    return { items: rows.map(pub) };
  }

  @Public()
  @Get(":kind/:slug")
  @ApiDoc({ tag: "site", summary: "One published item (the requested language, else English)", responses: { 200: { description: "OK", schema: fullItem }, 404: err("not_found") } })
  async one(@Param("kind") kind: string, @Param("slug") slug: string, @Query("lang") lang?: string) {
    const k = kindSchema.safeParse(kind);
    if (!k.success || !/^[a-z0-9-]{1,80}$/.test(slug)) throw new NotFoundException({ error: "not_found" });
    const r = await this.db.run({ userId: "", orgId: null }, async (c) =>
      (await c.query<Row>("select * from content_item where status = 'published' and kind = $1 and slug = $2 order by (lang = $3) desc, (lang = 'en') desc limit 1", [k.data, slug, lang === "ar" ? "ar" : "en"])).rows[0]);
    if (!r) throw new NotFoundException({ error: "not_found" });
    return full(r);
  }
}

/** Saqrih staff write, review and publish. */
@Controller("orgs/:orgId/platform/content")
@UseGuards(TenantGuard, PermissionGuard)
export class PlatformContentController {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  @Get()
  @RequirePermission("content.manage")
  @ApiDoc({ tag: "site", summary: "All content, any status", responses: { 200: { description: "OK", schema: z.object({ items: z.array(staffItem) }) } } })
  async list(@Req() req: AppRequest) {
    const t = requireTenant(req);
    const rows = await this.db.run(t, async (c) => (await c.query<Row>("select * from app_content_list()")).rows);
    return { items: rows.map((r) => ({ ...full(r), id: r.id, status: r.status, version: r.version })) };
  }

  @Get(":id/versions")
  @RequirePermission("content.manage")
  @ApiDoc({ tag: "site", summary: "Every saved version of an item, newest first", responses: { 200: { description: "OK", schema: z.object({ items: z.array(z.object({ version: z.number().int(), status: z.string(), title: z.string(), body: z.string(), sources: z.string(), changedAt: z.string() })) }) } } })
  async versions(@Req() req: AppRequest, @Param("id") raw: string) {
    const t = requireTenant(req);
    const rows = await this.db.run(t, async (c) => (await c.query<{ version: number; status: string; title: string; body: string; sources: string; changed_at: Date }>("select * from app_content_versions($1)", [pathId(raw)])).rows);
    return { items: rows.map((r) => ({ version: r.version, status: r.status, title: r.title, body: r.body, sources: r.sources, changedAt: r.changed_at.toISOString() })) };
  }

  @Post()
  @HttpCode(201)
  @RequirePermission("content.manage")
  @ApiDoc({ tag: "site", summary: "Create a draft", body: saveSchema, responses: { 201: { description: "Created", schema: z.object({ id: z.string().uuid() }) }, 409: err("slug_in_use") } })
  async create(@Req() req: AppRequest, @Body() body: unknown) {
    return { id: await this.save(req, uuidv7(), body, "created") };
  }

  @Put(":id")
  @HttpCode(200)
  @RequirePermission("content.manage")
  @ApiDoc({ tag: "site", summary: "Save changes (back to draft: it must be reviewed again). version must match", body: saveSchema, responses: { 200: { description: "OK", schema: z.object({ id: z.string().uuid() }) }, 409: err("stale or slug_in_use") } })
  async update(@Req() req: AppRequest, @Param("id") raw: string, @Body() body: unknown) {
    return { id: await this.save(req, pathId(raw), body, "saved") };
  }

  private async save(req: AppRequest, id: string, body: unknown, expect: "created" | "saved"): Promise<string> {
    const t = requireTenant(req);
    const b = parseInput(saveSchema, body);
    const r = await this.db.run(t, async (c) =>
      (await c.query<{ r: string }>("select app_content_save($1, $2, $3, $4, $5, $6, $7, $8, $9) as r", [id, b.kind, b.slug, b.lang, b.title, b.summary, b.body, b.sources, b.version])).rows[0]!.r,
    ).catch((e: { code?: string }) => {
      if (e.code === "23505") throw new ConflictException({ error: "slug_in_use" });
      throw e;
    });
    if (r === "stale") throw new ConflictException({ error: "stale" });
    if (r !== expect) throw new NotFoundException({ error: "not_found" });
    await this.audit.record({ actorUserId: t.userId, orgId: t.orgId, action: `content.${r}`, resourceType: "content_item", resourceId: id, outcome: "allowed", requestId: t.requestId });
    return id;
  }

  @Post(":id/move")
  @HttpCode(200)
  @RequirePermission("content.manage")
  @ApiDoc({ tag: "site", summary: "submit (for review), publish (by someone other than the last editor), archive or restore", body: moveSchema, responses: { 200: { description: "OK", schema: z.object({ ok: z.boolean() }) }, 404: err("not_found"), 409: err("needs_other_reviewer or invalid_transition") } })
  async move(@Req() req: AppRequest, @Param("id") raw: string, @Body() body: unknown) {
    const t = requireTenant(req);
    const id = pathId(raw);
    const { action } = parseInput(moveSchema, body);
    const r = await this.db.run(t, async (c) => (await c.query<{ r: string }>("select app_content_move($1, $2) as r", [id, action])).rows[0]!.r);
    if (r === "not_found") throw new NotFoundException({ error: "not_found" });
    if (r !== "ok") throw new ConflictException({ error: r });
    await this.audit.record({ actorUserId: t.userId, orgId: t.orgId, action: `content.${action}`, resourceType: "content_item", resourceId: id, outcome: "allowed", requestId: t.requestId });
    return { ok: true };
  }
}
