import { Injectable } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { DbService } from "../db/db.service";

export interface AuditEntry {
  actorUserId: string | null;
  orgId: string | null;
  action: string;
  resourceType?: string;
  resourceId?: string;
  outcome: "allowed" | "denied" | "error";
  requestId?: string;
}

/**
 * Writes append-only audit events in their own transaction, so a denied or failed request is still
 * recorded. Entries carry references only, never document contents or personal values.
 */
@Injectable()
export class AuditService {
  constructor(private readonly db: DbService) {}

  async record(e: AuditEntry): Promise<void> {
    await this.db.run({ userId: e.actorUserId ?? "", orgId: e.orgId }, (c) =>
      c.query(
        `insert into audit_event (id, actor_user_id, org_id, action, resource_type, resource_id, outcome, request_id)
         values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [uuidv7(), e.actorUserId, e.orgId, e.action, e.resourceType ?? null, e.resourceId ?? null, e.outcome, e.requestId ?? null],
      ),
    );
  }
}
