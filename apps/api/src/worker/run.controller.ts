import { createHash, timingSafeEqual } from "node:crypto";
import { Controller, Headers, HttpCode, NotFoundException, Post, UnauthorizedException } from "@nestjs/common";
import type { AppConfig } from "@saqrih/config";
import { errorResponseSchema } from "@saqrih/validation";
import { z } from "zod";
import { Public } from "../auth/guards";
import { ApiDoc } from "../openapi/api-doc";
import { workerDeps } from "./main";
import { type WorkerDeps, runOnce } from "./runner";

/**
 * Where no worker process can run all the time (Vercel), a scheduler calls this every few minutes instead and
 * one call works through what is due. Needs CRON_SECRET and the worker's own database role; without them the
 * route does not exist. The worker's connection is only opened here, never for ordinary API requests.
 */
export class ScheduledWorker {
  private deps?: WorkerDeps;
  constructor(private readonly config: AppConfig | null) {}
  get secret(): string | null {
    return this.config?.CRON_SECRET && this.config.DATABASE_WORKER_URL ? this.config.CRON_SECRET : null;
  }
  get(): WorkerDeps {
    this.deps ??= workerDeps(this.config as AppConfig);
    return this.deps;
  }
}

/** One call: passes until nothing is left to do, or about four minutes (Vercel stops functions at five). */
const BUDGET_MS = 240_000;
const runSchema = z.object({ passes: z.number().int(), reminders: z.number().int(), jobs: z.number().int(), billing: z.number().int() });
const digest = (v: string) => createHash("sha256").update(v).digest();

@Controller("internal/worker")
export class WorkerRunController {
  constructor(private readonly worker: ScheduledWorker) {}

  @Public()
  @Post("run")
  @HttpCode(200)
  @ApiDoc({
    tag: "platform",
    summary: "Scheduled worker run (Authorization: Bearer CRON_SECRET). Not there unless the deployment sets one",
    responses: { 200: { description: "OK", schema: runSchema }, 401: { description: "bad_secret", schema: errorResponseSchema }, 404: { description: "Not configured", schema: errorResponseSchema } },
  })
  async run(@Headers("authorization") auth?: string) {
    const secret = this.worker.secret;
    if (!secret) throw new NotFoundException({ error: "not_found" });
    if (!timingSafeEqual(digest(auth ?? ""), digest(`Bearer ${secret}`))) throw new UnauthorizedException({ error: "bad_secret" });
    const deps = this.worker.get();
    const started = Date.now();
    const total = { passes: 0, reminders: 0, jobs: 0, billing: 0 };
    while (Date.now() - started < BUDGET_MS) {
      const r = await runOnce(deps);
      const jobs = r.jobs.done + r.jobs.retry + r.jobs.dead;
      total.passes += 1;
      total.reminders += r.reminders.sent;
      total.jobs += jobs;
      total.billing += r.billing;
      if (!r.reminders.sent && !jobs) break;
    }
    deps.log.info(total, "scheduled worker run");
    return total;
  }
}
