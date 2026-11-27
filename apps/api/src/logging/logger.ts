import { Writable } from "node:stream";
import pino, { type Logger } from "pino";

/**
 * Patterns that must never reach a log line. Applied to the serialised line, so they catch values
 * in messages, objects, URLs and error text alike (threat T7).
 */
export const SCRUB_RULES: ReadonlyArray<[RegExp, string]> = [
  [/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "[REDACTED_TOKEN]"],
  [/\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/gi, "[REDACTED_IBAN]"],
  [/(?<!\d)\d{11}(?!\d)/g, "[REDACTED_QID]"],
  [/(?<![\w.-])[\w.+-]+@[\w-]+\.[\w.-]+/g, "[REDACTED_EMAIL]"],
];

export function scrub(line: string): string {
  return SCRUB_RULES.reduce((s, [re, sub]) => s.replace(re, sub), line);
}

/** A stream that scrubs each serialised log line before passing it on. */
export function scrubbingStream(target: NodeJS.WritableStream): Writable {
  return new Writable({
    write(chunk: Buffer, _enc, cb) {
      target.write(scrub(chunk.toString("utf8")), cb);
    },
  });
}

export function createLogger(level: string, target: NodeJS.WritableStream = process.stdout, service = "saqrih-api"): Logger {
  return pino(
    {
      level,
      base: { service },
      redact: { paths: ["req.headers.authorization", "req.headers.cookie", "*.password", "*.token"], censor: "[REDACTED]" },
      timestamp: pino.stdTimeFunctions.isoTime,
    },
    scrubbingStream(target),
  );
}
