/**
 * Rule metadata shared by every calculator (master prompt §12): a versioned rule with its status, the
 * employment framework it applies to, effective dates, sources, assumptions, limitations, and, while it is a
 * draft, the questions counsel must answer. Calculations are deterministic code, never a model.
 *
 * Status:
 *  - "general": arithmetic or calendar logic that states no legal rule (for example days between two
 *    dates). Can be released without legal review.
 *  - "draft-pending-counsel": encodes a reading of Qatar law that has NOT been reviewed by Qatar counsel.
 *    Never released; shown only as a labelled preview where an operator explicitly allows it.
 *  - "counsel-approved": reviewed by Qatar counsel; `approvedBy` and `approvedOn` must be filled in.
 *  - "owner-approved" (M7.1, the owner's decision to waive counsel review): the rule was checked against the
 *    official text of every primary source (each source carries `checkedOn`), every open question was
 *    answered from that text or turned into a stated assumption, and the owner approved it. Shown as
 *    "checked against the official text", never as legal advice or as reviewed by a lawyer.
 */
export type RuleStatus = "general" | "draft-pending-counsel" | "counsel-approved" | "owner-approved";

export interface RuleSource {
  title: string;
  url?: string;
  /** "primary" = the law's own text; "secondary" = a summary (firm note, newspaper). */
  kind: "primary" | "secondary";
  /** ISO date the rule was checked against this source's official text (primary sources). */
  checkedOn?: string;
  /** Where the copy that was checked is kept in the repository (docs/sources). */
  copy?: string;
}

export interface RuleMeta {
  code: string;
  version: string;
  status: RuleStatus;
  title: string;
  /** The employment framework the rule applies to, or null for general tools. */
  framework: string | null;
  /** ISO date the rule takes effect (null = not tied to a date). */
  effectiveFrom: string | null;
  /** ISO date after which this version no longer applies (null = still current). */
  effectiveTo: string | null;
  sources: RuleSource[];
  assumptions: string[];
  limitations: string[];
  /** Must be empty for counsel-approved rules. */
  openQuestions: string[];
  approvedBy?: string;
  approvedOn?: string;
}

/** A released rule may be shown as a normal result. Drafts only in an explicitly enabled preview. */
export function isReleased(rule: RuleMeta): boolean {
  if (rule.status === "general") return true;
  const signedOff = Boolean(rule.approvedBy && rule.approvedOn) && rule.openQuestions.length === 0;
  if (rule.status === "counsel-approved") return signedOff;
  if (rule.status === "owner-approved") {
    const primary = rule.sources.filter((x) => x.kind === "primary");
    return signedOff && primary.length > 0 && primary.every((x) => Boolean(x.checkedOn && x.url));
  }
  return false;
}

/**
 * Picks the rule version in force on `asOf` (ISO date). Versions must not overlap; null bounds are open.
 * Returns null when no version covers the date (the calculator then says so instead of guessing).
 */
export function ruleInForce<T extends { rule: RuleMeta }>(versions: readonly T[], asOf: string): T | null {
  return (
    versions.find((v) => (v.rule.effectiveFrom === null || v.rule.effectiveFrom <= asOf) && (v.rule.effectiveTo === null || asOf <= v.rule.effectiveTo)) ?? null
  );
}

/** A user-correctable input problem: which field, and a stable code the UI can explain. */
export class InputError extends Error {
  constructor(
    readonly field: string,
    readonly code: string,
  ) {
    super(`${field}: ${code}`);
  }
}

/** One line of a result: a label and a formatted value (English; the explanation is part of the rule). */
export interface Line {
  label: string;
  value: string;
}

export interface ToolResult {
  rule: RuleMeta;
  /** The main answer, shown large. */
  headline: Line;
  /** Other figures worth showing. */
  figures: Line[];
  /** How the answer was reached, step by step. */
  steps: Line[];
  /** Things the user must know about this particular result (for example "not eligible: under one year"). */
  warnings: string[];
}

const DAY_MS = 86_400_000;

/** Parses YYYY-MM-DD strictly (a real calendar date) to a UTC timestamp. */
export function isoDay(value: string, field: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new InputError(field, "date_format");
  const [y, m, d] = value.split("-").map(Number) as [number, number, number];
  const t = Date.UTC(y, m - 1, d);
  const back = new Date(t);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== m - 1 || back.getUTCDate() !== d) throw new InputError(field, "date_invalid");
  return t;
}

export const toIso = (t: number): string => new Date(t).toISOString().slice(0, 10);
export const addDays = (t: number, n: number): number => t + n * DAY_MS;
export const daysBetween = (a: number, b: number): number => Math.round((b - a) / DAY_MS);

/** Round half away from zero to 2 decimals using integer cents. */
export function roundQar(value: number): number {
  return (Math.sign(value) * Math.round(Math.abs(value) * 100 + Number.EPSILON)) / 100;
}

export const qar = (n: number): string =>
  `QAR ${roundQar(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const num = (n: number, digits = 2): string => n.toLocaleString("en-US", { maximumFractionDigits: digits });
