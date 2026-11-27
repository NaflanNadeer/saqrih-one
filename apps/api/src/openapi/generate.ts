import { RequestMethod, type Type } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { z } from "zod";
import { AUTH_ONLY, IS_PUBLIC, REQUIRED_PERMISSION } from "../auth/guards";
import { API_DOC, type ApiDocMeta } from "./api-doc";

export interface RouteInfo {
  method: string;
  /** Express-style path, e.g. /orgs/:orgId/employees */
  path: string;
  controller: Type;
  handler: string;
  doc?: ApiDocMeta;
  isPublic: boolean;
  authOnly: boolean;
  permission?: string;
}

const join = (...parts: (string | undefined)[]) =>
  "/" +
  parts
    .flatMap((p) => (p ?? "").split("/"))
    .filter(Boolean)
    .join("/");

/** Every route declared on the given controllers, read from Nest's own decorator metadata. */
export function listRoutes(controllers: Type[]): RouteInfo[] {
  const routes: RouteInfo[] = [];
  for (const ctrl of controllers) {
    const base = Reflect.getMetadata(PATH_METADATA, ctrl) as string | undefined;
    const proto = ctrl.prototype as Record<string, unknown>;
    for (const name of Object.getOwnPropertyNames(proto)) {
      const fn = proto[name];
      if (name === "constructor" || typeof fn !== "function") continue;
      const method = Reflect.getMetadata(METHOD_METADATA, fn) as RequestMethod | undefined;
      if (method === undefined) continue;
      const read = <T>(key: string) => (Reflect.getMetadata(key, fn) ?? Reflect.getMetadata(key, ctrl)) as T | undefined;
      routes.push({
        method: RequestMethod[method] as string,
        path: join(base, Reflect.getMetadata(PATH_METADATA, fn) as string | undefined),
        controller: ctrl,
        handler: name,
        doc: Reflect.getMetadata(API_DOC, fn) as ApiDocMeta | undefined,
        isPublic: read<boolean>(IS_PUBLIC) === true,
        authOnly: read<boolean>(AUTH_ONLY) === true,
        permission: Reflect.getMetadata(REQUIRED_PERMISSION, fn) as string | undefined,
      });
    }
  }
  return routes.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
}

function schema(s: z.ZodType, io: "input" | "output"): Record<string, unknown> {
  const out = z.toJSONSchema(s, { io, unrepresentable: "any", target: "draft-2020-12" }) as Record<string, unknown>;
  delete out.$schema;
  return out;
}

const STANDARD_ERRORS: Record<number, string> = {
  401: "Missing or invalid token, or MFA required for this role (error: mfa_required)",
  403: "The role lacks the required permission (audited)",
  404: "Not found. Other organisations' resources are indistinguishable from missing ones",
};

/** Builds the OpenAPI 3.1 document from route metadata and the zod schemas used at runtime. */
export function buildOpenApi(controllers: Type[], version: string): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const r of listRoutes(controllers)) {
    const d = r.doc;
    if (!d) continue;
    const oaPath = r.path.replace(/:([A-Za-z]+)/g, "{$1}");
    const params: Record<string, unknown>[] = [...r.path.matchAll(/:([A-Za-z]+)/g)].map((m) => ({
      name: m[1],
      in: "path",
      required: true,
      schema: (m[1] ?? "").endsWith("Id") ? { type: "string", format: "uuid" } : { type: "string" },
    }));
    if (d.query) {
      const q = schema(d.query, "input") as { properties?: Record<string, unknown>; required?: string[] };
      for (const [name, s] of Object.entries(q.properties ?? {})) {
        params.push({ name, in: "query", required: (q.required ?? []).includes(name) && !(s as { default?: unknown }).default, schema: s });
      }
    }
    const responses: Record<string, unknown> = {};
    for (const [code, res] of Object.entries(d.responses)) {
      responses[code] = {
        description: res.description,
        ...(res.schema || res.contentType
          ? { content: { [res.contentType ?? "application/json"]: res.schema ? { schema: schema(res.schema, "output") } : { schema: { type: "string" } } } }
          : {}),
      };
    }
    if (!r.isPublic) {
      const tenant = r.path.startsWith("/orgs/:orgId");
      for (const code of tenant ? [401, 403, 404] : [401]) {
        responses[code] ??= { description: STANDARD_ERRORS[code] };
      }
    }
    const op: Record<string, unknown> = {
      operationId: `${r.controller.name.replace(/Controller$/, "")}_${r.handler}`,
      tags: [d.tag],
      summary: d.summary,
      ...(d.description ? { description: d.description } : {}),
      ...(params.length ? { parameters: params } : {}),
      responses,
      security: r.isPublic ? [] : [{ bearer: [] }],
      ...(r.permission ? { "x-permission": r.permission } : {}),
      ...(d.developmentOnly ? { "x-development-only": true } : {}),
    };
    if (d.body) op.requestBody = { required: true, content: { "application/json": { schema: schema(d.body, "input") } } };
    if (d.binaryBody) {
      op.requestBody = {
        required: true,
        description: d.binaryBody.description,
        content: Object.fromEntries(d.binaryBody.contentTypes.map((ct) => [ct, { schema: { type: "string", contentMediaType: ct } }])),
      };
    }
    (paths[oaPath] ??= {})[r.method.toLowerCase()] = op;
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "Saqrih One API",
      version,
      description:
        "Generated from route metadata and the runtime zod schemas (scripts: pnpm --filter @saqrih/api openapi). " +
        "Every /orgs/{orgId} route requires the token's selected workspace to equal orgId and an active membership.",
    },
    components: { securitySchemes: { bearer: { type: "http", scheme: "bearer", bearerFormat: "JWT" } } },
    paths,
  };
}
