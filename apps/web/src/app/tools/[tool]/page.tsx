import { type Field, InputError, type Line, type ToolResult, findTool, isReleased, submitted } from "@saqrih/calculations";
import { notFound } from "next/navigation";
import { isMessageKey } from "@/i18n/messages";
import { getT } from "@/i18n/server";
import { config } from "@/lib/server";
import s from "../tools.module.css";

type Sp = Promise<Record<string, string | string[] | undefined>>;

/** Query values as plain strings; a repeated parameter keeps its first value. */
function values(q: Awaited<Sp>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(q)) {
    const one = Array.isArray(v) ? v[0] : v;
    if (typeof one === "string") out[k] = one.slice(0, 64);
  }
  return out;
}

export async function generateMetadata({ params }: { params: Promise<{ tool: string }> }) {
  const tool = findTool((await params).tool);
  return { title: tool ? `${tool.rule.title} · Saqrih One` : "Saqrih One" };
}

/**
 * One free tool: a GET form (so a result can be bookmarked; nothing is stored), the result with every
 * step, assumption, limitation and source, and a text summary. Drafts not yet checked against the official text are off
 * unless FREE_TOOLS_DRAFTS=preview, and then always under a "draft, not legal advice" banner.
 */
export default async function ToolPage({ params, searchParams }: { params: Promise<{ tool: string }>; searchParams: Sp }) {
  const tool = findTool((await params).tool);
  if (!tool) notFound();
  const { t, lang } = await getT();
  const released = isReleased(tool.rule);
  const v = values(await searchParams);

  if (!released && !config.draftToolsPreview) {
    return (
      <>
        <p>
          <a href="/tools">← {t("freeTools")}</a>
        </p>
        <h1>{tool.rule.title}</h1>
        <p className={`${s.badge} ${s.draft}`}>{t("draftTool")}</p>
        <h2>{t("awaitingReview")}</h2>
        <p>{t("awaitingReviewText")}</p>
      </>
    );
  }

  let result: ToolResult | null = null;
  let error: InputError | null = null;
  if (submitted(tool, v)) {
    try {
      result = tool.run(v);
    } catch (e) {
      if (!(e instanceof InputError)) throw e;
      error = e;
    }
  }
  const query = new URLSearchParams(v).toString();
  const errorText = (code: string) => {
    const key = `f_${code}`;
    return isMessageKey(key) ? t(key) : code;
  };
  const english = lang === "ar" ? { lang: "en", dir: "ltr" as const } : {};

  return (
    <>
      <p>
        <a href="/tools">← {t("freeTools")}</a>
      </p>
      <h1>{tool.rule.title}</h1>
      {released ? null : (
        <p className={s.draftBanner} role="note">
          {t("draftToolBanner")}
        </p>
      )}
      {tool.rule.status === "owner-approved" && tool.rule.approvedOn ? <p className="help">{t("checkedNote", { date: tool.rule.approvedOn })}</p> : null}
      <p {...english}>{tool.summary}</p>
      {lang === "ar" ? <p className="help">{t("englishOnlyNote")}</p> : null}

      <form method="get" action={`/tools/${tool.id}`} className={s.form} noValidate>
        {error ? (
          <p role="alert" className={s.fieldError}>
            {t("fixFields")}
          </p>
        ) : null}
        <div className={s.fields}>
          {tool.fields.map((f) => (
            <FieldInput key={f.name} f={f} value={v[f.name]} lang={lang} error={error?.field === f.name ? errorText(error.code) : null} />
          ))}
        </div>
        <p>
          <button>{t("calculate")}</button>
        </p>
      </form>

      {result ? (
        <section aria-labelledby="result" className={s.result}>
          <h2 id="result" {...english}>
            {result.headline.label}
          </h2>
          <p className={s.headline} data-testid="headline">
            {result.headline.value}
          </p>
          {result.warnings.length ? (
            <ul className={s.warnings} {...english}>
              {result.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          ) : null}
          <Lines lines={result.figures} english={english} />
          <p className="help">{t("estimateNotice")}</p>
          <p>
            <a href={`/tools/${tool.id}/summary.txt?${query}`} download>
              {t("downloadSummary")}
            </a>
          </p>
          <h3>{t("howCalculated")}</h3>
          <Lines lines={result.steps} english={english} />
        </section>
      ) : null}

      <section aria-labelledby="about">
        <h2 id="about">{t("assumptions")}</h2>
        <ul {...english}>
          {tool.rule.assumptions.map((a) => (
            <li key={a}>{a}</li>
          ))}
        </ul>
        <h2>{t("limitations")}</h2>
        <ul {...english}>
          {tool.rule.limitations.map((a) => (
            <li key={a}>{a}</li>
          ))}
        </ul>
        {tool.rule.sources.length ? (
          <>
            <h2>{t("sources")}</h2>
            <ul {...english}>
              {tool.rule.sources.map((src) => (
                <li key={src.title}>
                  {src.url ? (
                    <a href={src.url} rel="noopener noreferrer">
                      {src.title}
                    </a>
                  ) : (
                    src.title
                  )}{" "}
                  ({src.kind === "primary" ? t("primarySource") : t("secondarySource")})
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {tool.rule.openQuestions.length ? (
          <>
            <h2>{t("openQuestions")}</h2>
            <ul {...english}>
              {tool.rule.openQuestions.map((a) => (
                <li key={a}>{a}</li>
              ))}
            </ul>
          </>
        ) : null}
        <p className="help">
          {t("ruleVersion", { code: tool.rule.code, version: tool.rule.version })}
          {tool.rule.framework ? <span {...english}> · {tool.rule.framework}</span> : null}
        </p>
      </section>

      <aside className={s.cta} aria-labelledby="cta">
        <h2 id="cta">{t("ctaTitle")}</h2>
        <p>
          {t("ctaText")} <a href="/sign-in">{t("signIn")}</a>
        </p>
      </aside>
    </>
  );
}

function Lines({ lines, english }: { lines: Line[]; english: object }) {
  return (
    <dl className={s.lines} {...english}>
      {lines.map((l) => (
        <div key={l.label} className="contents">
          <dt>{l.label}</dt>
          <dd>{l.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function FieldInput({ f, value, lang, error }: { f: Field; value: string | undefined; lang: "en" | "ar"; error: string | null }) {
  const id = `f-${f.name}`;
  const err = error ? `${id}-error` : undefined;
  const common = { id, name: f.name, "aria-invalid": error ? true : undefined, "aria-describedby": err, className: error ? s.invalid : undefined };
  const label = f.label[lang];
  if (f.kind === "checkbox") {
    return (
      <label className="check" htmlFor={id}>
        <input type="checkbox" {...common} value="on" defaultChecked={value === "on" || value === "true"} /> {label}
      </label>
    );
  }
  return (
    <label htmlFor={id}>
      {label}
      {f.kind === "select" ? (
        <select {...common} defaultValue={value ?? f.default}>
          {f.options!.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      ) : (
        <input
          {...common}
          type={f.kind === "date" ? "date" : "text"}
          inputMode={f.kind === "money" || f.kind === "number" ? "decimal" : f.kind === "integer" ? "numeric" : undefined}
          defaultValue={value ?? (f.default === "today" ? "" : f.default) ?? ""}
          required={f.required}
          autoComplete="off"
        />
      )}
      {f.help ? <span className={s.hint}>{f.help}</span> : null}
      {error ? (
        <span id={err} className={s.fieldError}>
          {error}
        </span>
      ) : null}
    </label>
  );
}
