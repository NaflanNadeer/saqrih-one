import { Injectable, OnModuleDestroy } from "@nestjs/common";
import { Pool, type PoolClient, types } from "pg";

// DATE columns (OID 1082) stay as 'YYYY-MM-DD' strings. The default converts them to a JS Date at
// local midnight, which shifts expiry and joining dates by a day in some server time zones.
types.setTypeParser(1082, (v: string) => v);

export interface DbSession {
  userId: string;
  orgId: string | null;
  /**
   * Set only when an agency user acts on a client company's data (orgId = the client). RLS then
   * re-checks this delegation live on every statement and limits rows to its scopes (migration 0006).
   */
  delegationId?: string | null;
  /** Database-enforced read-only transaction (break-glass support reads). */
  readOnly?: boolean;
}

/**
 * The only path to the database. Every unit of work runs in a transaction with the caller's
 * user and org bound through set_config(..., true), which Postgres RLS reads (ADR-003).
 * The pool connects as saqrih_app, which has no BYPASSRLS and owns no tables.
 */
@Injectable()
export class DbService implements OnModuleDestroy {
  private readonly pool: Pool;

  constructor(connectionString: string) {
    this.pool = new Pool({ connectionString, max: 10, idleTimeoutMillis: 10_000 });
  }

  async run<T>(session: DbSession, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query(session.readOnly ? "begin transaction read only" : "begin");
      await client.query(
        "select set_config('app.user_id', $1, true), set_config('app.org_id', $2, true), set_config('app.delegation_id', $3, true)",
        [session.userId, session.orgId ?? "", session.delegationId ?? ""],
      );
      const result = await fn(client);
      await client.query("commit");
      return result;
    } catch (err) {
      await client.query("rollback").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async ping(): Promise<boolean> {
    const r = await this.pool.query("select 1 as ok");
    return r.rows[0]?.ok === 1;
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
