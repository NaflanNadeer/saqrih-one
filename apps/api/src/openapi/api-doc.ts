import { SetMetadata } from "@nestjs/common";
import type { z } from "zod";

export const API_DOC = "saqrih:apiDoc";

export interface ApiResponseDoc {
  description: string;
  schema?: z.ZodType;
  /** Defaults to application/json. */
  contentType?: string;
}

export interface ApiDocMeta {
  summary: string;
  tag: string;
  description?: string;
  query?: z.ZodObject;
  body?: z.ZodType;
  /** For uploads: accepted media types for a binary body. */
  binaryBody?: { contentTypes: string[]; description: string };
  responses: Record<number, ApiResponseDoc>;
  /** Present only when DEV_AUTH_ENABLED is on and never in production. */
  developmentOnly?: boolean;
}

/**
 * Documents a route for the generated OpenAPI 3.1 contract. Every route must carry one; the route
 * inventory test fails otherwise, so the document can never silently fall behind the code.
 */
export const ApiDoc = (meta: ApiDocMeta) => SetMetadata(API_DOC, meta);
