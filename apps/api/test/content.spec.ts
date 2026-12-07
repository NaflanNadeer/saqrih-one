import type { INestApplication } from "@nestjs/common";
import { runJobs } from "../src/worker/runner";
import { loadSeed, orgId, startApp, testWorkerDeps, tokenFor, type Seed } from "./helpers";

// M17.4: content management with editorial review and kept versions; staff told about website messages.

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>["http"];
let s: Seed;
beforeAll(async () => {
  s = loadSeed();
  ({ app, http } = await startApp());
});
afterAll(() => app.close());

test("published help reaches the website in each language, falling back to English", async () => {
  const en = (await http.get("/public/content?kind=help&lang=en")).body.items as { slug: string }[];
  expect(en.map((i) => i.slug)).toEqual(expect.arrayContaining(["getting-started-personal", "link-to-your-employer", "import-employees"]));
  expect((await http.get("/public/content/help/getting-started-personal?lang=ar")).body.lang).toBe("ar");
  expect((await http.get("/public/content/help/link-to-your-employer?lang=ar")).body).toMatchObject({ lang: "en", title: "Linking your account to your employer" });
  expect((await http.get("/public/content?kind=secret")).status).toBe(400);
  expect((await http.get("/public/content/help/no-such-page")).status).toBe(404);
});

test("a draft is private; publishing needs a second person; an edit goes back for review; every version is kept", async () => {
  const p = orgId(s, "P");
  const admin = { Authorization: `Bearer ${await tokenFor(s, "P", "platform_admin")}` };
  const support = { Authorization: `Bearer ${await tokenFor(s, "P", "platform_support")}` };
  const slug = `notice-period-${Date.now()}`;
  const body = { kind: "guide", slug, lang: "en", title: "Notice periods", summary: "How notice works", body: "## Notice\nSample text.", sources: "Labour Law No. 14 of 2004, Art. 49" };
  const id = (await http.post(`/orgs/${p}/platform/content`).set(admin).send(body)).body.id as string;
  expect((await http.post(`/orgs/${p}/platform/content`).set(admin).send(body)).body.error).toBe("slug_in_use");
  const live = () => http.get(`/public/content/guide/${slug}`);
  expect((await live()).status).toBe(404);

  const move = (who: { Authorization: string }, action: string) => http.post(`/orgs/${p}/platform/content/${id}/move`).set(who).send({ action });
  expect((await move(admin, "publish")).body.error).toBe("invalid_transition"); // not submitted yet
  expect((await move(admin, "submit")).body).toEqual({ ok: true });
  expect((await move(admin, "publish")).body.error).toBe("needs_other_reviewer");
  expect((await move(support, "publish")).body).toEqual({ ok: true });
  expect((await live()).body).toMatchObject({ title: "Notice periods", sources: "Labour Law No. 14 of 2004, Art. 49" });

  const item = ((await http.get(`/orgs/${p}/platform/content`).set(admin)).body.items as { id: string; version: number }[]).find((i) => i.id === id)!;
  expect((await http.put(`/orgs/${p}/platform/content/${id}`).set(admin).send({ ...body, title: "Notice periods (updated)", version: item.version - 1 })).body.error).toBe("stale");
  expect((await http.put(`/orgs/${p}/platform/content/${id}`).set(admin).send({ ...body, title: "Notice periods (updated)", version: item.version })).status).toBe(200);
  expect((await live()).status).toBe(404); // back to draft until reviewed again
  const versions = (await http.get(`/orgs/${p}/platform/content/${id}/versions`).set(admin)).body.items as { version: number; status: string; title: string }[];
  expect(versions.map((v) => v.status)).toEqual(["draft", "published", "in_review", "draft"]);
  expect(versions[0]!.title).toBe("Notice periods (updated)");

  expect((await http.get(`/orgs/${orgId(s, "A")}/platform/content`).set("Authorization", `Bearer ${await tokenFor(s, "A", "company_admin")}`)).status).toBe(403);
});

test("Saqrih staff get an email when a website message arrives, without its text", async () => {
  const name = `Sample Lead ${Date.now()}`;
  await http.post("/public/contact").send({ kind: "demo", name, email: `l-${Date.now()}@sample.test`, company: "Sample Trading", employees: 12, message: "PRIVATE TEXT" });
  const deps = { ...testWorkerDeps(), webUrl: "https://saqrih.example" };
  for (let i = 0; i < 100 && !deps.email.captured.some((m) => m.subject.includes(name)); i++) await runJobs(deps, new Date());
  const mail = deps.email.captured.find((m) => m.subject.includes(name))!;
  expect(mail.subject).toBe(`New website demo request: ${name}, Sample Trading (12 employees)`);
  expect(mail.text).toContain("https://saqrih.example/platform/leads");
  expect(mail.text).not.toContain("PRIVATE TEXT");
  await deps.db.onModuleDestroy();
});
