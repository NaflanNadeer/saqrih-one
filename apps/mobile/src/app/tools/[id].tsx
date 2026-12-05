import { type Field as ToolField, InputError, type ToolResult, findTool, isReleased } from "@saqrih/calculations";
import { isMessageKey } from "@saqrih/i18n";
import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { useSession } from "@/lib/session";
import { Button, Card, Check, Choice, DateField, Field, H2, Line, Muted, P, Screen } from "@/lib/ui";

const List = ({ title, items }: { title: string; items: readonly string[] }) =>
  items.length ? (
    <>
      <H2>{title}</H2>
      {items.map((x) => (
        <P key={x}>{`• ${x}`}</P>
      ))}
    </>
  ) : null;

export default function Tool() {
  const tool = findTool(useLocalSearchParams<{ id: string }>().id);
  const { t, lang } = useSession();
  const [values, setValues] = useState<Record<string, string | undefined>>({});
  const [result, setResult] = useState<ToolResult | null>(null);
  const [error, setError] = useState<InputError | null>(null);
  // Rules still waiting for approval never reach the app.
  if (!tool || !isReleased(tool.rule)) {
    return (
      <Screen title={t("freeTools")} back="/tools">
        <P>{t("noItems")}</P>
      </Screen>
    );
  }

  const set = (name: string) => (v: string) => {
    setValues((x) => ({ ...x, [name]: v }));
    setResult(null); // never leave an old answer under new numbers
  };
  const calculate = () => {
    setError(null);
    setResult(null);
    try {
      setResult(tool.run(values));
    } catch (e) {
      if (!(e instanceof InputError)) throw e;
      setError(e);
    }
  };
  const field = (f: ToolField) => {
    const key = `f_${error?.code}`;
    const wrong = error?.field === f.name ? (isMessageKey(key) ? t(key) : error.code) : null;
    const common = { label: f.label[lang], help: f.help, error: wrong, onChange: set(f.name) };
    if (f.kind === "checkbox") return <Check key={f.name} label={common.label} value={values[f.name] === "on"} onChange={(on) => set(f.name)(on ? "on" : "")} />;
    if (f.kind === "date") return <DateField key={f.name} {...common} value={values[f.name] ?? ""} />;
    if (f.kind === "select") return <Choice key={f.name} label={common.label} options={f.options!} value={values[f.name] ?? f.default ?? f.options![0]!.value} onChange={set(f.name)} />;
    return <Field key={f.name} {...common} numeric value={values[f.name] ?? f.default ?? ""} />;
  };
  return (
    <Screen title={tool.rule.title} back="/tools">
      <Muted>{tool.summary}</Muted>
      {tool.rule.status === "owner-approved" && tool.rule.approvedOn ? <Muted>{t("checkedNote", { date: tool.rule.approvedOn })}</Muted> : null}
      <Card>
        {tool.fields.map(field)}
        <Button label={t("calculate")} onPress={calculate} />
        {error ? <P live>{t("fixFields")}</P> : null}
      </Card>
      {result ? (
        <Card>
          <P live>{`${result.headline.label}: ${result.headline.value}`}</P>
          {result.warnings.map((w) => (
            <P key={w}>{`! ${w}`}</P>
          ))}
          {result.figures.map((l) => (
            <Line key={l.label} label={l.label} value={l.value} />
          ))}
          <Muted>{t("estimateNotice")}</Muted>
          <H2>{t("howCalculated")}</H2>
          {result.steps.map((l) => (
            <Line key={l.label} label={l.label} value={l.value} />
          ))}
        </Card>
      ) : null}
      <List title={t("assumptions")} items={tool.rule.assumptions} />
      <List title={t("limitations")} items={tool.rule.limitations} />
      <List title={t("sources")} items={tool.rule.sources.map((x) => x.title)} />
      <List title={t("openQuestions")} items={tool.rule.openQuestions} />
      <Muted>{t("ruleVersion", { code: tool.rule.code, version: tool.rule.version })}</Muted>
    </Screen>
  );
}
