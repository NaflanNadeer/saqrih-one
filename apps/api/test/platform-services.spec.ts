import { createServer, type Server, type Socket } from "node:net";
import { createServer as createHttp } from "node:http";
import type { AddressInfo } from "node:net";
import { loadConfig } from "@saqrih/config";
import { EmailRejected } from "../src/platform/providers";
import { ClamAvScanner, S3BlobStore, SmtpEmailProvider } from "../src/platform/services";
import { clock, qatarToday } from "../src/worker/queue";
import { TEST_MASTER_KEY, inDays, oneDayClock } from "./helpers";

// M10.1, with SIMULATED services: the failures a real service will not produce on demand.
// The same adapters run against real Mailpit, SeaweedFS and ClamAV in services.spec.ts.
const servers: { close(): unknown }[] = [];
afterAll(() => servers.forEach((x) => x.close()));
async function listen(onSocket: (s: Socket) => void): Promise<number> {
  const server: Server = createServer((s) => {
    s.on("error", () => undefined);
    onSocket(s);
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return (server.address() as AddressInfo).port;
}

describe("malware scanner fails closed", () => {
  const scan = async (reply: string | null, timeout = 2000) => {
    const port = await listen((s) => {
      s.once("data", () => (reply === null ? undefined : s.end(reply)));
    });
    return new ClamAvScanner("127.0.0.1", port, timeout).scan(Buffer.from("x"));
  };
  test("only a clear verdict counts", async () => {
    expect(await scan("stream: OK\0")).toBe("clean");
    expect(await scan("stream: Eicar-Test-Signature FOUND\0")).toBe("infected");
    for (const bad of ["INSTREAM size limit exceeded. ERROR\0", "stream: OK", "stream: OK\0stream: X FOUND\0", "", "OK\0"]) await expect(scan(bad)).rejects.toThrow("malware scanner unavailable");
    await expect(scan(null, 200)).rejects.toThrow("malware scanner unavailable"); // hangs
    await expect(new ClamAvScanner("127.0.0.1", 1).scan(Buffer.from("x"))).rejects.toThrow("malware scanner unavailable"); // not running
  });
});

describe("email failures", () => {
  const send = async (rcptReply: string, security: "none" | "starttls" = "none") => {
    const port = await listen((s) => {
      s.write("220 test\r\n");
      s.on("data", (d) => {
        const line = d.toString();
        s.write(line.startsWith("RCPT") ? `${rcptReply}\r\n` : line.startsWith("DATA") ? "354 go\r\n" : "250 ok\r\n");
      });
    });
    return new SmtpEmailProvider({ host: "127.0.0.1", port, security, from: "Saqrih <no-reply@sample.test>", timeoutMs: 1000 }).send({ to: "secret.person@sample.test", subject: "s", text: "t" });
  };
  test("a refused address is final, a temporary problem is retried, and no error names the person", async () => {
    await expect(send("550 no such user")).rejects.toBeInstanceOf(EmailRejected);
    const temporary = await send("451 try later secret.person@sample.test").catch((e: Error) => e);
    expect(temporary).not.toBeInstanceOf(EmailRejected);
    expect(String((temporary as Error).stack)).not.toContain("secret.person");
  });
  test("never falls back to an unencrypted connection", async () => {
    await expect(send("250 ok", "starttls")).rejects.toThrow("email provider unavailable");
  });
});

describe("file storage", () => {
  const store = async (status: number) => {
    const http = createHttp((_q, r) => r.writeHead(status).end());
    servers.push(http);
    await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
    return new S3BlobStore({ endpoint: `http://127.0.0.1:${(http.address() as AddressInfo).port}`, region: "x", bucket: "b", accessKeyId: "k", secretAccessKey: "s" });
  };
  test("a publicly readable bucket stops the app from starting; odd keys never reach the bucket", async () => {
    const s = await store(200);
    await expect(s.verifyPrivate()).rejects.toThrow("publicly readable");
    const id = "0a000000-0000-7000-8000-000000000001";
    for (const key of ["../x", `org/${id}/att/../../x`, `org/${id}/att/${id}/x`, `org/${id}/att/${id}?acl`, `/org/${id}/att/${id}`, `org/${id}/att/%2e%2e`]) await expect(s.get(key)).rejects.toThrow("invalid storage key");
  });
  test("storage errors are errors, not empty files", async () => {
    await expect((await store(403)).get("org/0a000000-0000-7000-8000-000000000001/att/0a000000-0000-7000-8000-000000000001")).rejects.toThrow("403");
  });
});

describe("production configuration", () => {
  const good = {
    NODE_ENV: "production", DATABASE_APP_URL: "postgres://app:x@db/saqrih", DOCUMENT_MASTER_KEY: TEST_MASTER_KEY, OIDC_ISSUER: "https://id.example.com/realms/saqrih", OIDC_CLIENT_ID: "saqrih-web",
    STORAGE_DRIVER: "s3", S3_ENDPOINT: "https://s3.example.com", S3_BUCKET: "saqrih-files", S3_ACCESS_KEY_ID: "k", S3_SECRET_ACCESS_KEY: "s",
    SCANNER: "clamav", CLAMAV_HOST: "clamav", EMAIL_DRIVER: "smtp", SMTP_HOST: "smtp.example.com", SMTP_FROM: "Saqrih One <no-reply@example.com>",
  };
  test("complete settings are accepted", () => expect(loadConfig(good).STORAGE_DRIVER).toBe("s3"));
  test.each([
    ["S3_SECRET_ACCESS_KEY", undefined], ["S3_ENDPOINT", "http://s3.example.com"], ["S3_BUCKET", undefined], ["STORAGE_DRIVER", "local"], ["SCANNER", "dev-eicar"], ["CLAMAV_HOST", undefined],
    ["EMAIL_DRIVER", "capture"], ["SMTP_HOST", undefined], ["SMTP_FROM", "x\r\nBcc: y@z.test"], ["SMTP_SECURITY", "none"], ["SMTP_USER", "only-user"], ["OIDC_ISSUER", undefined],
    ["DOCUMENT_MASTER_KEY", "ZGV2LW9ubHktbWFzdGVyLWtleS1ub3Qtc2VjcmV0ISE="], ["DATABASE_APP_URL", "postgres://saqrih_app:dev-app-pw@db/saqrih"], ["DEV_AUTH_ENABLED", "true"],
  ])("refuses to start with %s = %s", (k, v) => expect(() => loadConfig({ ...good, [k]: v })).toThrow(/Invalid configuration/));
});

describe("one Qatar day per test file", () => {
  afterEach(() => jest.restoreAllMocks());
  test("the product's day changes at midnight in Qatar; a test run that crosses it keeps its day", () => {
    const [before, after] = ["2026-12-03T20:59:59Z", "2026-12-03T21:00:01Z"].map((x) => new Date(x)) as [Date, Date];
    expect([qatarToday(before), qatarToday(after)]).toEqual(["2026-12-03", "2026-12-04"]);
    const saved = clock.now;
    clock.now = oneDayClock(before);
    const due = inDays(20);
    jest.spyOn(Date, "now").mockReturnValue(after.getTime());
    expect([inDays(20), qatarToday()]).toEqual([due, "2026-12-03"]);
    clock.now = saved;
  });
});
