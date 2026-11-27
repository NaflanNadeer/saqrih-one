import { BadRequestException, NotFoundException } from "@nestjs/common";
import { uuidSchema } from "@saqrih/validation";
import type { z } from "zod";

/** Validates input against a zod schema. Failures return field paths only, never the submitted values. */
export function parseInput<T extends z.ZodType>(schema: T, value: unknown, error = "invalid_body"): z.output<T> {
  const r = schema.safeParse(value);
  if (!r.success) {
    const fields = [...new Set(r.error.issues.map((i) => i.path.join(".") || "_"))];
    throw new BadRequestException({ error, fields });
  }
  return r.data;
}

/** Path ids that are not UUIDs are indistinguishable from ids that do not exist (404, never 400). */
export function pathId(value: unknown): string {
  const r = uuidSchema.safeParse(value);
  if (!r.success) throw new NotFoundException({ error: "not_found" });
  return r.data;
}
