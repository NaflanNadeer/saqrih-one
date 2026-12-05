import { createHmac, timingSafeEqual } from "node:crypto";
import { BadRequestException, Body, ConflictException, Controller, Get, Headers, HttpCode, NotFoundException, Param, Post, Req, StreamableFile, UnauthorizedException, UseGuards } from "@nestjs/common";
import {
  billingChangeSchema,
  billingDiscountSchema,
  billingSchema,
  billingStartSchema,
  errorResponseSchema,
  paymentWebhookSchema,
  platformBillingSchema,
  platformDiscountSchema,
  platformFeatureSchema,
  platformFeaturesSchema,
  platformPaidSchema,
} from "@saqrih/validation";
import type { PoolClient } from "pg";
import { z } from "zod";
import { AuditService } from "../audit/audit.service";
import { PermissionGuard, Public, RequirePermission, TenantGuard } from "../auth/guards";
import { DbService } from "../db/db.service";
import { type AppRequest, requireTenant } from "../http/request";
import { parseInput, pathId } from "../http/validate";
import { ApiDoc } from "../openapi/api-doc";
import { letterPdf } from "../requests/letter";
import { qatarToday } from "../worker/queue";

const err = (description: string) => ({ description, schema: errorResponseSchema });
const okSchema = z.object({ ok: z.boolean() });
const ORDER = ["starter", "standard", "professional", "agency_small", "agency_growth", "agency_large"];
const qar = (d: number) => d / 100;

/** The gateway's shared secret. Without one, the webhook does not exist. */
export class PaymentWebhookSecret {
  constructor(readonly secret: string | null) {}
}

interface Sub {
  plan: string; cycle: string; status: string; period_start: string; period_end: string; cancel_at_period_end: boolean;
  next_plan: string | null; next_cycle: string | null; discount_code: string | null; discount_pct: number;
}
interface Invoice { id: string; number: string; plan: string; cycle: string; period_start: string; period_end: string; amount: number; discount: number; total: number; status: string; due_on: string; paid_at: Date | null }

const SUB = `select plan, cycle, status, period_start::text, period_end::text, cancel_at_period_end, next_plan, next_cycle, discount_code, discount_pct from subscription where org_id = $1`;
const INVOICE = "select id, number, plan, cycle, period_start::text, period_end::text, amount, discount, total, status, due_on::text, paid_at from invoice where org_id = $1";

/** A company's plan, usage and invoices. No card data ever reaches Saqrih. */
@Controller("orgs/:orgId")
@UseGuards(TenantGuard, PermissionGuard)
export class BillingController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  private record(req: AppRequest, action: string, resourceId: string) {
    const t = requireTenant(req);
    return this.audit.record({ actorUserId: t.userId, orgId: t.orgId, action, resourceType: "subscription", resourceId, outcome: "allowed", requestId: t.requestId });
  }

  private async limits(c: PoolClient, orgId: string, plan: string) {
    // Employees for a company; client companies for an agency. The plan must be for this kind of organisation.
    const r = (await c.query<{ employees: number; active: number }>(
      `select p.employees, case when o.kind = 'agency'
              then (select count(*)::int from delegation d where d.agency_org_id = o.id and d.revoked_at is null and (d.expires_at is null or d.expires_at > now()))
              else (select count(*)::int from employee where org_id = o.id and status = 'active') end as active
         from plan_price p join organisation o on o.kind = p.kind where o.id = $1 and p.plan = $2`, [orgId, plan])).rows[0];
    if (!r) throw new NotFoundException({ error: "not_found" });
    if (r.active > r.employees) throw new ConflictException({ error: "over_limit" });
  }

  @Get("billing")
  @RequirePermission("billing.manage")
  @ApiDoc({ tag: "billing", summary: "Plan, usage, prices and invoices (null subscription: a pilot without a plan)", responses: { 200: { description: "OK", schema: billingSchema } } })
  async get(@Req() req: AppRequest) {
    const t = requireTenant(req);
    return this.db.run(t, async (c) => {
      const s = (await c.query<Sub>(SUB, [t.orgId])).rows[0];
      const plans = (await c.query<{ plan: string; employees: number; monthly: number; annual: number }>(
        "select p.* from plan_price p join organisation o on o.kind = p.kind where o.id = $1", [t.orgId])).rows
        .sort((a, b) => ORDER.indexOf(a.plan) - ORDER.indexOf(b.plan));
      const active = (await c.query<{ n: number }>(
        `select case when o.kind = 'agency'
                then (select count(*)::int from delegation d where d.agency_org_id = o.id and d.revoked_at is null and (d.expires_at is null or d.expires_at > now()))
                else (select count(*)::int from employee where org_id = o.id and status = 'active') end as n from organisation o where o.id = $1`, [t.orgId])).rows[0]!.n;
      const invoices = (await c.query<Invoice>(`${INVOICE} order by created_at desc limit 50`, [t.orgId])).rows;
      return {
        subscription: s
          ? { plan: s.plan, cycle: s.cycle, status: s.status, periodStart: s.period_start, periodEnd: s.period_end, cancelAtPeriodEnd: s.cancel_at_period_end,
              nextPlan: s.next_plan, nextCycle: s.next_cycle, discountCode: s.discount_code, discountPercent: s.discount_pct }
          : null,
        plans: plans.map((p) => ({ plan: p.plan, employees: p.employees, monthly: qar(p.monthly), annual: qar(p.annual) })),
        activeEmployees: active,
        invoices: invoices.map((i) => ({
          id: i.id, number: i.number, plan: i.plan, cycle: i.cycle, periodStart: i.period_start, periodEnd: i.period_end,
          amount: qar(i.amount), discount: qar(i.discount), total: qar(i.total), status: i.status, dueOn: i.due_on, paidAt: i.paid_at?.toISOString() ?? null,
        })),
      };
    });
  }

  @Post("billing/start")
  @HttpCode(200)
  @RequirePermission("billing.manage")
  @ApiDoc({ tag: "billing", summary: "Start a paid plan today, from a trial, a lapsed plan or none; issues the first invoice", body: billingStartSchema, responses: { 200: { description: "Started", schema: okSchema }, 409: err("already_subscribed or over_limit") } })
  async start(@Req() req: AppRequest, @Body() body: unknown) {
    const t = requireTenant(req);
    const b = parseInput(billingStartSchema, body);
    await this.db.run(t, async (c) => {
      await this.limits(c, t.orgId, b.plan);
      await c.query("select app_billing_start($1, $2, $3)", [b.plan, b.cycle, qatarToday()]);
    });
    await this.record(req, "billing.start", t.orgId);
    return { ok: true };
  }

  @Post("billing/change")
  @HttpCode(200)
  @RequirePermission("billing.manage")
  @ApiDoc({
    tag: "billing",
    summary: "Change plan or billing cycle",
    description: "In a trial: at once. On a paid plan: an upgrade at once (the new price from the next period); a downgrade or a new cycle from the next period.",
    body: billingChangeSchema,
    responses: { 200: { description: "Saved", schema: okSchema }, 404: err("No subscription"), 409: err("over_limit or not_active") },
  })
  async change(@Req() req: AppRequest, @Body() body: unknown) {
    const t = requireTenant(req);
    const b = parseInput(billingChangeSchema, body);
    await this.db.run(t, async (c) => {
      const s = (await c.query<Sub>(`${SUB} for update`, [t.orgId])).rows[0];
      if (!s) throw new NotFoundException({ error: "not_found" });
      if (!["trialing", "active", "past_due"].includes(s.status)) throw new ConflictException({ error: "not_active" });
      await this.limits(c, t.orgId, b.plan);
      if (s.status === "trialing") {
        await c.query("update subscription set plan = $2, cycle = $3, updated_at = now() where org_id = $1", [t.orgId, b.plan, b.cycle]);
      } else {
        const up = ORDER.indexOf(b.plan) > ORDER.indexOf(s.plan);
        await c.query(
          `update subscription set plan = case when $2 then $3 else plan end, next_plan = case when $2 or $3 = plan then null else $3 end,
             next_cycle = case when $4 = cycle then null else $4 end, updated_at = now() where org_id = $1`, [t.orgId, up, b.plan, b.cycle]);
      }
    });
    await this.record(req, "billing.change", t.orgId);
    return { ok: true };
  }

  @Post("billing/cancel")
  @HttpCode(200)
  @RequirePermission("billing.manage")
  @ApiDoc({ tag: "billing", summary: "Cancel at the end of the current period (or trial). Nothing is deleted", responses: { 200: { description: "Saved", schema: okSchema }, 404: err("No subscription") } })
  cancel(@Req() req: AppRequest) {
    return this.setCancel(req, true);
  }

  @Post("billing/resume")
  @HttpCode(200)
  @RequirePermission("billing.manage")
  @ApiDoc({ tag: "billing", summary: "Undo a cancellation before the period ends", responses: { 200: { description: "Saved", schema: okSchema }, 404: err("No subscription") } })
  resume(@Req() req: AppRequest) {
    return this.setCancel(req, false);
  }

  private async setCancel(req: AppRequest, cancel: boolean) {
    const t = requireTenant(req);
    const r = await this.db.run(t, (c) =>
      c.query("update subscription set cancel_at_period_end = $2, updated_at = now() where org_id = $1 and status in ('trialing', 'active', 'past_due')", [t.orgId, cancel]));
    if (!r.rowCount) throw new NotFoundException({ error: "not_found" });
    await this.record(req, cancel ? "billing.cancel" : "billing.resume", t.orgId);
    return { ok: true };
  }

  @Post("billing/discount")
  @HttpCode(200)
  @RequirePermission("billing.manage")
  @ApiDoc({ tag: "billing", summary: "Use a discount code on future invoices (one per subscription)", body: billingDiscountSchema, responses: { 200: { description: "Applied", schema: z.object({ percent: z.number() }) }, 409: err("invalid_code or discount_not_allowed") } })
  async discount(@Req() req: AppRequest, @Body() body: unknown) {
    const t = requireTenant(req);
    const { code } = parseInput(billingDiscountSchema, body);
    const percent = await this.db.run(t, async (c) => (await c.query<{ p: number }>("select app_redeem_discount($1, $2) as p", [code, qatarToday()])).rows[0]!.p);
    await this.record(req, "billing.discount", t.orgId);
    return { percent };
  }

  @Get("billing/invoices/:invoiceId/pdf")
  @RequirePermission("billing.manage")
  @ApiDoc({ tag: "billing", summary: "An invoice as PDF", responses: { 200: { description: "The invoice", contentType: "application/pdf" }, 404: err("Not found") } })
  async pdf(@Req() req: AppRequest, @Param("invoiceId") invoiceId: string) {
    const t = requireTenant(req);
    const id = pathId(invoiceId);
    const { i, company } = await this.db.run(t, async (c) => ({
      i: (await c.query<Invoice>(`${INVOICE} and id = $2`, [t.orgId, id])).rows[0],
      company: (await c.query<{ legal_name: string; cr_no: string | null }>("select legal_name, cr_no from organisation where id = $1", [t.orgId])).rows[0]!,
    }));
    if (!i) throw new NotFoundException({ error: "not_found" });
    const money = (d: number) => new Intl.NumberFormat("en-US", { minimumFractionDigits: 2 }).format(d / 100);
    const pdf = letterPdf([
      { text: "Saqrih One", bold: true, size: 15 },
      { text: `Invoice ${i.number}`, bold: true, size: 15, gap: 24 },
      { text: `Billed to: ${company.legal_name}${company.cr_no ? `, commercial registration ${company.cr_no}` : ""}`, gap: 12 },
      { text: `Period: ${i.period_start} to ${i.period_end}. Due: ${i.due_on}. Status: ${i.status}.` },
      { text: `${i.plan[0]!.toUpperCase()}${i.plan.slice(1)} plan, ${i.cycle}`, amount: money(i.amount), gap: 18 },
      ...(i.discount ? [{ text: "Discount", amount: `-${money(i.discount)}` }] : []),
      { text: "Total, in Qatari riyals", amount: money(i.total), bold: true },
      { text: "Pay by bank transfer quoting the invoice number. Card details are never collected by Saqrih.", gap: 18, size: 9 },
    ]);
    if (!pdf) throw new ConflictException({ error: "letter_characters" });
    await this.record(req, "billing.invoice_read", id);
    return new StreamableFile(pdf, { type: "application/pdf", disposition: `attachment; filename="${i.number}.pdf"` });
  }
}

/** Saqrih staff: every subscription and open invoice, discount codes, and bank transfers received. */
@Controller("orgs/:orgId/platform/billing")
@UseGuards(TenantGuard, PermissionGuard)
export class PlatformBillingController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @RequirePermission("platform.billing")
  @ApiDoc({ tag: "platform-admin", summary: "Subscriptions and open invoices", responses: { 200: { description: "OK", schema: platformBillingSchema } } })
  async list(@Req() req: AppRequest) {
    const t = requireTenant(req);
    return this.db.run(t, async (c) => {
      const subs = (await c.query("select * from app_platform_billing()")).rows;
      const open = (await c.query("select * from app_platform_open_invoices()")).rows;
      return {
        subscriptions: subs.map((s) => ({ orgId: s.org_id, name: s.legal_name, plan: s.plan, cycle: s.cycle, status: s.status, periodEnd: String(s.period_end), openInvoices: s.open_invoices, openTotal: qar(Number(s.open_total)) })),
        openInvoices: open.map((i) => ({ id: i.id, number: i.number, name: i.legal_name, total: qar(i.total), dueOn: String(i.due_on) })),
      };
    });
  }

  @Get("features")
  @RequirePermission("platform.billing")
  @ApiDoc({ tag: "platform-admin", summary: "Global feature switches and per-organisation overrides", responses: { 200: { description: "OK", schema: platformFeaturesSchema } } })
  async features(@Req() req: AppRequest) {
    const t = requireTenant(req);
    const rows = await this.db.run(t, async (c) => (await c.query("select * from app_platform_features()")).rows);
    return { items: rows.map((r) => ({ scope: r.scope, orgId: r.org_id, name: r.legal_name, feature: r.feature, enabled: r.enabled, updatedAt: r.updated_at.toISOString() })) };
  }

  @Post("features")
  @HttpCode(200)
  @RequirePermission("platform.billing")
  @ApiDoc({
    tag: "platform-admin",
    summary: "Switch a feature for everyone (orgId absent) or one organisation; enabled null goes back to the plan. maintenance: customers wait",
    body: platformFeatureSchema,
    responses: { 200: { description: "Saved", schema: okSchema }, 404: err("No such organisation") },
  })
  async setFeature(@Req() req: AppRequest, @Body() body: unknown) {
    const t = requireTenant(req);
    const b = parseInput(platformFeatureSchema, body);
    const ok = await this.db.run(t, async (c) => (await c.query<{ ok: boolean }>("select app_platform_set_feature($1, $2, $3) as ok", [b.orgId ?? null, b.feature, b.enabled])).rows[0]!.ok);
    if (!ok) throw new NotFoundException({ error: "not_found" });
    await this.audit.record({ actorUserId: t.userId, orgId: t.orgId, action: "platform.feature", resourceType: "feature", resourceId: `${b.orgId ?? "all"}:${b.feature}:${b.enabled}`, outcome: "allowed", requestId: t.requestId });
    return { ok: true };
  }

  @Post("discounts")
  @HttpCode(201)
  @RequirePermission("platform.billing")
  @ApiDoc({ tag: "platform-admin", summary: "Create a discount code", body: platformDiscountSchema, responses: { 201: { description: "Created", schema: okSchema }, 409: err("code_taken") } })
  async discount(@Req() req: AppRequest, @Body() body: unknown) {
    const t = requireTenant(req);
    const b = parseInput(platformDiscountSchema, body);
    const made = await this.db.run(t, async (c) => (await c.query<{ ok: boolean }>("select app_platform_discount($1, $2, $3, $4) as ok", [b.code, b.percent, b.validUntil, b.maxUses])).rows[0]!.ok);
    if (!made) throw new ConflictException({ error: "code_taken" });
    await this.audit.record({ actorUserId: t.userId, orgId: t.orgId, action: "billing.discount_create", resourceType: "discount_code", resourceId: b.code.toUpperCase(), outcome: "allowed", requestId: t.requestId });
    return { ok: true };
  }

  @Post("invoices/:invoiceId/paid")
  @HttpCode(200)
  @RequirePermission("platform.billing")
  @ApiDoc({ tag: "platform-admin", summary: "Record a bank transfer for an invoice", body: platformPaidSchema, responses: { 200: { description: "Recorded", schema: okSchema }, 404: err("Not found or not open") } })
  async paid(@Req() req: AppRequest, @Param("invoiceId") invoiceId: string, @Body() body: unknown) {
    const t = requireTenant(req);
    const id = pathId(invoiceId);
    const { reference } = parseInput(platformPaidSchema, body);
    const ok = await this.db.run(t, async (c) => (await c.query<{ ok: boolean }>("select app_platform_invoice_paid($1, $2) as ok", [id, reference])).rows[0]!.ok);
    if (!ok) throw new NotFoundException({ error: "not_found" });
    await this.audit.record({ actorUserId: t.userId, orgId: t.orgId, action: "billing.invoice_paid", resourceType: "invoice", resourceId: id, outcome: "allowed", requestId: t.requestId });
    return { ok: true };
  }
}

/**
 * A payment gateway tells us an invoice is paid. Signed with a shared secret over "<timestamp>.<raw body>" (HMAC-SHA256,
 * hex), at most 5 minutes old; each event id counts once. Off (404) until PAYMENT_WEBHOOK_SECRET is set.
 */
@Controller("billing")
export class PaymentWebhookController {
  constructor(
    private readonly db: DbService,
    private readonly hook: PaymentWebhookSecret,
  ) {}

  @Post("webhook")
  @Public()
  @HttpCode(200)
  @ApiDoc({ tag: "billing", summary: "Payment gateway webhook (signed; idempotent)", body: paymentWebhookSchema, responses: { 200: { description: "Handled", schema: z.object({ outcome: z.string() }) }, 401: err("bad_signature"), 404: err("Not configured") } })
  async webhook(@Req() req: AppRequest & { rawBody?: Buffer }, @Headers("x-saqrih-timestamp") ts?: string, @Headers("x-saqrih-signature") sig?: string) {
    if (!this.hook.secret) throw new NotFoundException({ error: "not_found" });
    const raw = req.rawBody ?? Buffer.alloc(0);
    const expected = createHmac("sha256", this.hook.secret).update(`${ts ?? ""}.`).update(raw).digest();
    const given = Buffer.from(/^[0-9a-f]{64}$/.test(sig ?? "") ? (sig as string) : "", "hex");
    const fresh = /^\d{10}$/.test(ts ?? "") && Math.abs(Date.now() / 1000 - Number(ts)) <= 300;
    if (!fresh || given.length !== expected.length || !timingSafeEqual(given, expected)) throw new UnauthorizedException({ error: "bad_signature" });
    let json: unknown;
    try {
      json = JSON.parse(raw.toString("utf8"));
    } catch {
      throw new BadRequestException({ error: "invalid_body" });
    }
    const b = parseInput(paymentWebhookSchema, json);
    const outcome = await this.db.run({ userId: "", orgId: null }, async (c) =>
      (await c.query<{ o: string }>("select app_payment_received($1, $2, $3, $4) as o", [b.id, b.invoiceNumber, Math.round(b.amount * 100), b.reference])).rows[0]!.o);
    return { outcome };
  }
}
