import { Body, Controller, Get, HttpCode, NotFoundException, Param, Post, Put, Query, Req, UseGuards } from "@nestjs/common";
import { errorResponseSchema, notificationListQuerySchema, notificationPreferencesSchema, notificationSchema } from "@saqrih/validation";
import { AuditService } from "../audit/audit.service";
import { z } from "zod";
import { PermissionGuard, RequirePermission, TenantGuard } from "../auth/guards";
import { DbService } from "../db/db.service";
import { type AppRequest, requireTenant } from "../http/request";
import { parseInput, pathId } from "../http/validate";
import { ApiDoc } from "../openapi/api-doc";

interface NotificationRow {
  id: string;
  kind: "document.expiry" | "case.update" | "renewal.submitted" | "renewal.reviewed" | "leave.requested" | "leave.decided" | "request.update";
  document_id: string | null;
  data: Record<string, unknown>;
  created_at: Date;
  read_at: Date | null;
}

const toNotification = (r: NotificationRow) => ({
  id: r.id,
  kind: r.kind,
  documentId: r.document_id,
  data: r.data,
  createdAt: r.created_at.toISOString(),
  readAt: r.read_at?.toISOString() ?? null,
});

interface PreferenceRow {
  email_document_expiry: boolean;
  email_case_updates: boolean;
  email_renewals: boolean;
}
const PREF_SELECT = "select email_document_expiry, email_case_updates, email_renewals from notification_preference where org_id = $1 and user_id = $2";
const toPreferences = (r?: PreferenceRow) => ({
  emailDocumentExpiry: r?.email_document_expiry ?? true,
  emailCaseUpdates: r?.email_case_updates ?? true,
  emailRenewals: r?.email_renewals ?? true,
});

/** The caller's own in-app notifications in the selected organisation. RLS also filters by user. */
@Controller("orgs/:orgId/notifications")
@UseGuards(TenantGuard, PermissionGuard)
export class NotificationsController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  @Get("preferences")
  @RequirePermission("org.read")
  @ApiDoc({
    tag: "notifications",
    summary: "My email preferences in this organisation (no saved row means every email is on)",
    responses: { 200: { description: "OK", schema: notificationPreferencesSchema } },
  })
  async getPreferences(@Req() req: AppRequest) {
    const t = requireTenant(req);
    return this.db.run(t, async (c) => toPreferences((await c.query<PreferenceRow>(`${PREF_SELECT}`, [t.orgId, t.userId])).rows[0]));
  }

  @Put("preferences")
  @RequirePermission("org.read")
  @ApiDoc({
    tag: "notifications",
    summary: "Set my email preferences in this organisation",
    body: notificationPreferencesSchema,
    responses: { 200: { description: "OK", schema: notificationPreferencesSchema }, 400: { description: "Invalid body", schema: errorResponseSchema } },
  })
  async putPreferences(@Req() req: AppRequest, @Body() body: unknown) {
    const t = requireTenant(req);
    const p = parseInput(notificationPreferencesSchema, body);
    const row = await this.db.run(t, async (c) => {
      await c.query(
        `insert into notification_preference (org_id, user_id, email_document_expiry, email_case_updates, email_renewals) values ($1, $2, $3, $4, $5)
         on conflict (org_id, user_id) do update set email_document_expiry = excluded.email_document_expiry,
           email_case_updates = excluded.email_case_updates, email_renewals = excluded.email_renewals, updated_at = now()`,
        [t.orgId, t.userId, p.emailDocumentExpiry, p.emailCaseUpdates, p.emailRenewals],
      );
      return (await c.query<PreferenceRow>(PREF_SELECT, [t.orgId, t.userId])).rows[0];
    });
    await this.audit.record({
      actorUserId: t.userId, orgId: t.orgId, action: "notification.preferences_update", resourceType: "notification_preference",
      resourceId: t.userId, outcome: "allowed", requestId: t.requestId,
    });
    return toPreferences(row);
  }

  @Get()
  @RequirePermission("org.read")
  @ApiDoc({
    tag: "notifications",
    summary: "My notifications, newest first",
    query: notificationListQuerySchema,
    responses: { 200: { description: "OK", schema: z.object({ items: z.array(notificationSchema), unread: z.number().int() }) } },
  })
  async list(@Req() req: AppRequest, @Query() query: unknown) {
    const t = requireTenant(req);
    const q = parseInput(notificationListQuerySchema, query, "invalid_query");
    return this.db.run(t, async (c) => {
      const rows = await c.query<NotificationRow>(
        `select id, kind, document_id, data, created_at, read_at from notification
          where org_id = $1 and user_id = $2 ${q.unread === "true" ? "and read_at is null" : ""}
          order by created_at desc limit $3`,
        [t.orgId, t.userId, q.limit],
      );
      const unread = await c.query<{ n: number }>("select count(*)::int as n from notification where org_id = $1 and user_id = $2 and read_at is null", [t.orgId, t.userId]);
      return { items: rows.rows.map(toNotification), unread: unread.rows[0]?.n ?? 0 };
    });
  }

  @Post(":notificationId/read")
  @HttpCode(200)
  @RequirePermission("org.read")
  @ApiDoc({
    tag: "notifications",
    summary: "Mark one of my notifications as read",
    responses: { 200: { description: "OK", schema: notificationSchema }, 404: { description: "Not found (or someone else's)", schema: errorResponseSchema } },
  })
  async read(@Req() req: AppRequest, @Param("notificationId") notificationId: string) {
    const t = requireTenant(req);
    const id = pathId(notificationId);
    const row = await this.db.run(t, async (c) =>
      (
        await c.query<NotificationRow>(
          `update notification set read_at = coalesce(read_at, now()) where org_id = $1 and user_id = $2 and id = $3
           returning id, kind, document_id, data, created_at, read_at`,
          [t.orgId, t.userId, id],
        )
      ).rows[0],
    );
    if (!row) throw new NotFoundException({ error: "not_found" });
    return toNotification(row);
  }
}
