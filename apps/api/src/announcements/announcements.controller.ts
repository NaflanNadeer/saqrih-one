import { Body, Controller, Get, HttpCode, NotFoundException, Param, Post, Req, UseGuards } from "@nestjs/common";
import { announcementCreateSchema, announcementListSchema, announcementReadersSchema, errorResponseSchema, uuidSchema } from "@saqrih/validation";
import { v7 as uuidv7 } from "uuid";
import { z } from "zod";
import { AuditService } from "../audit/audit.service";
import { PermissionGuard, RequirePermission, TenantGuard } from "../auth/guards";
import { DbService } from "../db/db.service";
import { type AppRequest, requireTenant } from "../http/request";
import { parseInput, pathId } from "../http/validate";
import { ApiDoc } from "../openapi/api-doc";

const err = (description: string) => ({ description, schema: errorResponseSchema });
const okSchema = z.object({ ok: z.boolean() });
/** Everyone who should read it: active members, except whoever wrote it. */
const READERS = "membership m where m.org_id = a.org_id and m.status = 'active' and m.user_id is not null and m.user_id <> a.created_by";

interface Row {
  id: string; title: string; body: string; needs_ack: boolean; mine: boolean; created_at: Date; withdrawn_at: Date | null; read_at: Date | null;
  confirmed: number; members: number;
}

/** What the company tells all its members. Everyone in the company reads; HR writes. Never agencies or Saqrih support. */
@Controller("orgs/:orgId/announcements")
@UseGuards(TenantGuard, PermissionGuard)
export class AnnouncementsController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  private record(req: AppRequest, action: string, resourceId: string) {
    const t = requireTenant(req);
    return this.audit.record({ actorUserId: t.userId, orgId: t.orgId, action, resourceType: "announcement", resourceId, outcome: "allowed", requestId: t.requestId });
  }

  @Get()
  @RequirePermission("org.read")
  @ApiDoc({ tag: "announcements", summary: "The latest 50 announcements. HR also sees withdrawn ones and how many people confirmed", responses: { 200: { description: "OK", schema: announcementListSchema } } })
  async list(@Req() req: AppRequest) {
    const t = requireTenant(req);
    const hr = t.permissions.has("announcement.manage");
    const counts = hr
      ? `(select count(distinct m.user_id)::int from ${READERS}) as members,
         (select count(distinct m.user_id)::int from ${READERS} and exists (select 1 from announcement_ack k where k.announcement_id = a.id and k.user_id = m.user_id)) as confirmed`
      : "0 as members, 0 as confirmed";
    const rows = await this.db.run(t, async (c) => (
      await c.query<Row>(
        `select a.id, a.title, a.body, a.needs_ack, a.created_by = $2 as mine, a.created_at, a.withdrawn_at, k.created_at as read_at, ${counts}
           from announcement a left join announcement_ack k on k.announcement_id = a.id and k.user_id = $2
          where a.org_id = $1 and ($3 or a.withdrawn_at is null) order by a.created_at desc, a.id desc limit 50`, [t.orgId, t.userId, hr])
    ).rows);
    return {
      items: rows.map((r) => ({
        id: r.id, title: r.title, body: r.body, needsAck: r.needs_ack, mine: r.mine, createdAt: r.created_at.toISOString(), readAt: r.read_at?.toISOString() ?? null,
        ...(hr ? { withdrawn: r.withdrawn_at !== null, confirmed: r.confirmed, members: r.members } : {}),
      })),
    };
  }

  @Post()
  @HttpCode(201)
  @RequirePermission("announcement.manage")
  @ApiDoc({
    tag: "announcements",
    summary: "Publish an announcement to everyone in the company (they are notified in the app)",
    body: announcementCreateSchema,
    responses: { 201: { description: "Published", schema: z.object({ id: uuidSchema }) }, 400: err("Invalid body") },
  })
  async create(@Req() req: AppRequest, @Body() body: unknown) {
    const t = requireTenant(req);
    const b = parseInput(announcementCreateSchema, body);
    const id = uuidv7();
    await this.db.run(t, async (c) => {
      await c.query("insert into announcement (id, org_id, title, body, needs_ack, created_by) values ($1, $2, $3, $4, $5, $6)", [id, t.orgId, b.title, b.body, b.needsAck, t.userId]);
      // Only a pointer, so that withdrawing an announcement takes its text away everywhere.
      await c.query(
        `insert into notification (id, org_id, user_id, kind, data)
         select gen_random_uuid(), a.org_id, r.user_id, 'announcement', jsonb_build_object('needsAck', a.needs_ack)
           from announcement a cross join lateral (select distinct m.user_id from ${READERS}) r where a.id = $1`, [id]);
    });
    await this.record(req, "announcement.publish", id);
    return { id };
  }

  @Post(":announcementId/read")
  @HttpCode(200)
  @RequirePermission("org.read")
  @ApiDoc({ tag: "announcements", summary: "Confirm that I have read it", responses: { 200: { description: "Saved", schema: okSchema }, 404: err("Not found, withdrawn, or needs no confirmation") } })
  async read(@Req() req: AppRequest, @Param("announcementId") announcementId: string) {
    const t = requireTenant(req);
    const id = pathId(announcementId);
    await this.db.run(t, async (c) => {
      const a = await c.query("select 1 from announcement where org_id = $1 and id = $2 and needs_ack and withdrawn_at is null", [t.orgId, id]);
      if (!a.rowCount) throw new NotFoundException({ error: "not_found" });
      await c.query("insert into announcement_ack (announcement_id, user_id, org_id) values ($1, $2, $3) on conflict do nothing", [id, t.userId, t.orgId]);
    });
    await this.record(req, "announcement.confirm", id);
    return { ok: true };
  }

  @Get(":announcementId/readers")
  @RequirePermission("announcement.manage")
  @ApiDoc({ tag: "announcements", summary: "Who has confirmed and who has not (not yet first)", responses: { 200: { description: "OK", schema: announcementReadersSchema }, 404: err("Not found") } })
  async readers(@Req() req: AppRequest, @Param("announcementId") announcementId: string) {
    const t = requireTenant(req);
    const id = pathId(announcementId);
    const rows = await this.db.run(t, async (c) => {
      if (!(await c.query("select 1 from announcement where org_id = $1 and id = $2", [t.orgId, id])).rowCount) throw new NotFoundException({ error: "not_found" });
      return (
        await c.query<{ name: string; read_at: Date | null }>(
          `select u.display_name as name, k.created_at as read_at
             from announcement a cross join lateral (select distinct m.user_id from ${READERS}) r join app_user u on u.id = r.user_id
             left join announcement_ack k on k.announcement_id = a.id and k.user_id = r.user_id
            where a.org_id = $1 and a.id = $2 order by k.created_at is not null, u.display_name`, [t.orgId, id])
      ).rows;
    });
    return { items: rows.map((r) => ({ name: r.name, readAt: r.read_at?.toISOString() ?? null })) };
  }

  @Post(":announcementId/withdraw")
  @HttpCode(200)
  @RequirePermission("announcement.manage")
  @ApiDoc({ tag: "announcements", summary: "Take it down for everyone except HR", responses: { 200: { description: "Withdrawn", schema: okSchema }, 404: err("Not found or already withdrawn") } })
  async withdraw(@Req() req: AppRequest, @Param("announcementId") announcementId: string) {
    const t = requireTenant(req);
    const id = pathId(announcementId);
    const r = await this.db.run(t, (c) => c.query("update announcement set withdrawn_at = now() where org_id = $1 and id = $2 and withdrawn_at is null", [t.orgId, id]));
    if (!r.rowCount) throw new NotFoundException({ error: "not_found" });
    await this.record(req, "announcement.withdraw", id);
    return { ok: true };
  }
}
