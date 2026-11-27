import { Controller, Get, HttpCode, NotFoundException, Param, Post, Query, Req, UseGuards } from "@nestjs/common";
import { errorResponseSchema, notificationListQuerySchema, notificationSchema } from "@saqrih/validation";
import { z } from "zod";
import { PermissionGuard, RequirePermission, TenantGuard } from "../auth/guards";
import { DbService } from "../db/db.service";
import { type AppRequest, requireTenant } from "../http/request";
import { parseInput, pathId } from "../http/validate";
import { ApiDoc } from "../openapi/api-doc";

interface NotificationRow {
  id: string;
  kind: "document.expiry" | "case.update";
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

/** The caller's own in-app notifications in the selected organisation. RLS also filters by user. */
@Controller("orgs/:orgId/notifications")
@UseGuards(TenantGuard, PermissionGuard)
export class NotificationsController {
  constructor(private readonly db: DbService) {}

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
