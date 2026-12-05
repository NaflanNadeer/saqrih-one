"use client";
import { type SifCheck, checkSifFile } from "@saqrih/calculations";
import { useState } from "react";

/** Reads the file in this browser tab and checks it here. Nothing is uploaded: this component makes no requests. */
export function WpsChecker({ text }: { text: Record<string, string> }) {
  const [result, setResult] = useState<(SifCheck & { name: string }) | null>(null);
  const [failed, setFailed] = useState(false);
  const pick = async (file: File | undefined) => {
    setResult(null);
    setFailed(false);
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) return setFailed(true);
    try {
      setResult({ ...checkSifFile(await file.text()), name: file.name });
    } catch {
      setFailed(true);
    }
  };
  const errors = result?.issues.filter((i) => i.level === "error") ?? [];
  const warnings = result?.issues.filter((i) => i.level === "warning") ?? [];
  const say = (code: string) => text[`w_${code}`] ?? code;
  return (
    <>
      <label>
        {text.pick}
        <input type="file" accept=".csv,text/csv" onChange={(e) => void pick(e.target.files?.[0])} />
      </label>
      {failed ? <p role="alert">{text.unreadable}</p> : null}
      {result ? (
        <section aria-live="polite">
          <h2>{result.name}</h2>
          <p>{text.summary?.replace("{n}", String(result.records)).replace("{month}", result.month ?? "?").replace("{total}", result.total === null ? "?" : (result.total / 100).toFixed(2))}</p>
          <p>
            <strong>{errors.length === 0 ? text.noErrors : text.errors?.replace("{n}", String(errors.length))}</strong>
            {warnings.length ? ` · ${text.warnings?.replace("{n}", String(warnings.length))}` : ""}
          </p>
          {result.issues.length ? (
            <ul>
              {result.issues.map((i, k) => (
                <li key={k}>
                  {i.level === "error" ? "✖" : "⚠"} {text.line?.replace("{n}", i.ref ?? "?")}: {say(i.code)}
                </li>
              ))}
            </ul>
          ) : null}
          <p className="help">{text.notBank}</p>
        </section>
      ) : null}
    </>
  );
}
