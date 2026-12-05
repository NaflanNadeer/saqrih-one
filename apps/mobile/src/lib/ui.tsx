import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { type Href, router } from "expo-router";
import { type ReactNode, useState } from "react";
import { ActivityIndicator, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, type TextStyle, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { type Picked, useSession } from "./session";

/** The web app's palette (apps/web/src/app/globals.css). */
export const color = {
  forest: "#162d24", sageStrong: "#4f6b57", surface: "#ffffff", ground: "#f4f7f4", border: "#dde5de", expired: "#b42318", due: "#8a5a00", ok: "#1f6f43",
};

export const P = ({ children, style, live }: { children: ReactNode; style?: TextStyle; live?: boolean }) => (
  <Text style={[s.text, style]} accessibilityLiveRegion={live ? "polite" : undefined}>
    {children}
  </Text>
);
export const Muted = ({ children }: { children: ReactNode }) => <Text style={[s.text, s.muted]}>{children}</Text>;
export const H2 = ({ children }: { children: ReactNode }) => (
  <Text style={s.h2} accessibilityRole="header" aria-level={2}>
    {children}
  </Text>
);

interface ScreenProps {
  title: string;
  /** Where the back link leads when the app was opened on this screen. */
  back?: Href;
  onRefresh?: () => unknown;
  children: ReactNode;
}
export function Screen({ title, back, onRefresh, children }: ScreenProps) {
  const { t, lang } = useSession();
  const [pulling, setPulling] = useState(false);
  const refresh = async () => {
    setPulling(true);
    await onRefresh?.();
    setPulling(false);
  };
  return (
    <SafeAreaView style={s.screen} edges={["top", "left", "right"]}>
      <ScrollView
        role="main"
        contentContainerStyle={s.content}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        refreshControl={onRefresh && Platform.OS !== "web" ? <RefreshControl refreshing={pulling} onRefresh={() => void refresh()} tintColor={color.forest} /> : undefined}
      >
        {back ? (
          <Pressable accessibilityRole="link" onPress={() => (router.canGoBack() ? router.back() : router.replace(back))} style={s.back}>
            <Text style={s.link}>
              {lang === "ar" ? "→" : "←"} {t("back")}
            </Text>
          </Pressable>
        ) : null}
        <Text style={s.h1} accessibilityRole="header" aria-level={1}>
          {title}
        </Text>
        {lang === "ar" ? <Muted>{t("draftArabic")}</Muted> : null}
        {children}
      </ScrollView>
    </SafeAreaView>
  );
}

export const Card = ({ children }: { children: ReactNode }) => <View style={s.card}>{children}</View>;

/** A card that opens another screen. */
export function LinkCard({ title, detail, href, children }: { title: string; detail?: string; href: Href; children?: ReactNode }) {
  return (
    <Pressable accessibilityRole="link" onPress={() => router.push(href)} style={({ pressed }) => [s.card, pressed && s.pressed]}>
      <Text style={s.strong}>{title}</Text>
      {detail ? <Muted>{detail}</Muted> : null}
      {children}
    </Pressable>
  );
}

export function Button({ label, onPress, secondary, busy, hint }: { label: string; onPress: () => unknown; secondary?: boolean; busy?: boolean; hint?: string }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={hint ? `${label}: ${hint}` : label}
      accessibilityState={{ disabled: busy, busy }}
      disabled={busy}
      onPress={() => void onPress()}
      style={({ pressed }) => [s.button, secondary && s.secondary, pressed && s.pressed]}
    >
      {busy ? <ActivityIndicator color={secondary ? color.forest : color.surface} /> : <Text style={[s.buttonText, secondary && { color: color.forest }]}>{label}</Text>}
    </Pressable>
  );
}

export function ErrorText({ error }: { error: unknown }) {
  const { errorText } = useSession();
  return error ? (
    <Text role="alert" style={s.error}>
      {errorText(error)}
    </Text>
  ) : null;
}

/** Loading, failed (with a way to try again), or the content. Content already shown stays through a failed refresh. */
export function Loaded<R>({ from, children }: { from: { data?: R; error?: unknown; reload: () => unknown }; children: (data: R) => ReactNode }) {
  const { t } = useSession();
  return (
    <>
      {from.error ? (
        <Card>
          <ErrorText error={from.error} />
          <Button secondary label={t("m_retry")} onPress={from.reload} />
        </Card>
      ) : null}
      {from.data !== undefined ? children(from.data) : from.error ? null : <ActivityIndicator accessibilityLabel={t("m_loading")} color={color.forest} style={s.loading} />}
    </>
  );
}

interface FieldProps {
  label: string;
  value: string;
  onChange: (v: string) => void;
  multiline?: boolean;
  numeric?: boolean;
  max?: number;
  help?: string;
  error?: string | null;
}
export function Field({ label, value, onChange, multiline, numeric, max, help, error }: FieldProps) {
  const { lang } = useSession();
  return (
    <View style={s.field}>
      <Text style={s.label}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        accessibilityHint={help}
        value={value}
        onChangeText={onChange}
        multiline={multiline}
        maxLength={max ?? 64}
        keyboardType={numeric ? "decimal-pad" : "default"}
        style={[s.input, multiline && s.multiline, { textAlign: lang === "ar" ? "right" : "left" }, error ? s.invalid : null]}
      />
      {help ? <Muted>{help}</Muted> : null}
      {error ? <Text role="alert" style={s.error}>{error}</Text> : null}
    </View>
  );
}

export function Choice<V extends string>({ label, options, value, onChange }: { label: string; options: { value: V; label: string }[]; value: V; onChange: (v: V) => void }) {
  return (
    <View style={s.field} accessibilityRole="radiogroup" accessibilityLabel={label}>
      <Text style={s.label}>{label}</Text>
      <View style={s.options}>
        {options.map((o) => {
          const on = o.value === value;
          return (
            <Pressable key={o.value} accessibilityRole="radio" accessibilityState={{ checked: on }} aria-checked={on} onPress={() => onChange(o.value)} style={[s.option, on && s.on]}>
              <Text style={[s.text, on && s.onText]}>{o.label}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

export function Check({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: value }} aria-checked={value} onPress={() => onChange(!value)} style={s.check}>
      <View style={[s.box, value && s.on]}>{value ? <Text style={s.onText}>✓</Text> : null}</View>
      <Text style={[s.text, s.grow]}>{label}</Text>
    </Pressable>
  );
}

const locale = (lang: string) => (lang === "ar" ? "ar-QA-u-nu-latn" : "en-GB");
export const dateText = (iso: string | null, lang: string) =>
  iso ? new Intl.DateTimeFormat(locale(lang), { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`)) : "–";
/** The date in Qatar. */
export const qatarDay = (at: string | number) => new Date(new Date(at).getTime() + 3 * 3_600_000).toISOString().slice(0, 10);
export const today = () => qatarDay(Date.now());

/** A date, picked from a small calendar that looks and reads the same on every phone. */
export function DateField({ label, value, onChange, min, help, error }: { label: string; value: string; onChange: (iso: string) => void; min?: string; help?: string; error?: string | null }) {
  const { t, lang } = useSession();
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState("2000-01");
  const [year, m] = month.split("-").map(Number) as [number, number];
  const move = (n: number) => setMonth(new Date(Date.UTC(year, m - 1 + n, 1)).toISOString().slice(0, 7));
  const days = new Date(Date.UTC(year, m, 0)).getUTCDate();
  const first = new Date(Date.UTC(year, m - 1, 1)).getUTCDay(); // weeks start on Sunday, as in Qatar
  const weeks = Array.from({ length: Math.ceil((first + days) / 7) }, (_, w) => Array.from({ length: 7 }, (_, d) => w * 7 + d - first + 1));
  const [back, next] = lang === "ar" ? ["›", "‹"] : ["‹", "›"];
  const step = (text: string, n: number, name: string) => (
    <Pressable accessibilityRole="button" accessibilityLabel={name} onPress={() => move(n)} style={s.step}>
      <Text style={s.strong}>{text}</Text>
    </Pressable>
  );
  return (
    <View style={s.field}>
      <Text style={s.label}>{label}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${value ? dateText(value, lang) : t("m_chooseDate")}`}
        accessibilityState={{ expanded: open }}
        aria-expanded={open}
        onPress={() => {
          setMonth((value || (min && min > today() ? min : today())).slice(0, 7));
          setOpen(!open);
        }}
        style={[s.input, s.center, error ? s.invalid : null]}
      >
        <Text style={s.text}>{value ? dateText(value, lang) : t("m_chooseDate")}</Text>
      </Pressable>
      {open ? (
        <View style={s.card}>
          <View style={s.row}>
            {step(back! + back!, -12, t("m_prevYear"))}
            {step(back!, -1, t("m_prevMonth"))}
            <Text style={[s.strong, s.grow, s.middle]} accessibilityLiveRegion="polite">
              {new Intl.DateTimeFormat(locale(lang), { month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(year, m - 1, 1)))}
            </Text>
            {step(next!, 1, t("m_nextMonth"))}
            {step(next! + next!, 12, t("m_nextYear"))}
          </View>
          {weeks.map((w) => (
            <View key={w[0]} style={s.row}>
              {w.map((d) => {
                const iso = `${month}-${String(d).padStart(2, "0")}`;
                if (d < 1 || d > days) return <View key={d} style={s.day} />;
                const off = min !== undefined && iso < min;
                return (
                  <Pressable
                    key={d}
                    accessibilityRole="button"
                    accessibilityLabel={dateText(iso, lang)}
                    accessibilityState={{ selected: iso === value, disabled: off }}
                    disabled={off}
                    onPress={() => {
                      onChange(iso);
                      setOpen(false);
                    }}
                    style={[s.day, iso === value && s.on]}
                  >
                    <Text style={[s.text, off && s.off, iso === value && s.onText]}>{d}</Text>
                  </Pressable>
                );
              })}
            </View>
          ))}
        </View>
      ) : null}
      {help ? <Muted>{help}</Muted> : null}
      {error ? <Text role="alert" style={s.error}>{error}</Text> : null}
    </View>
  );
}

/** One photo (camera or library) or PDF. */
export function FileField({ value, onChange }: { value: Picked | null; onChange: (f: Picked | null) => void }) {
  const { t } = useSession();
  const [denied, setDenied] = useState(false);
  const photo = async (camera: boolean) => {
    if (camera && !(await ImagePicker.requestCameraPermissionsAsync()).granted) return setDenied(true);
    setDenied(false);
    const o: ImagePicker.ImagePickerOptions = { mediaTypes: ["images"], quality: 0.7, preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible };
    const a = (await (camera ? ImagePicker.launchCameraAsync(o) : ImagePicker.launchImageLibraryAsync(o))).assets?.[0];
    if (a) onChange({ uri: a.uri, name: a.fileName ?? "photo.jpg", type: a.mimeType ?? "image/jpeg" });
  };
  const pdf = async () => {
    const a = (await DocumentPicker.getDocumentAsync({ type: "application/pdf" })).assets?.[0];
    if (a) onChange({ uri: a.uri, name: a.name, type: "application/pdf" });
  };
  if (value) {
    return (
      <View style={s.field}>
        <P live>{value.name}</P>
        <Button secondary label={t("m_removeFile")} onPress={() => onChange(null)} />
      </View>
    );
  }
  return (
    <View style={s.field}>
      <Text style={s.label}>{t("requestFile")}</Text>
      <View style={s.options}>
        {Platform.OS === "web" ? null : <Button secondary label={t("m_takePhoto")} onPress={() => photo(true)} />}
        <Button secondary label={t("m_choosePhoto")} onPress={() => photo(false)} />
        <Button secondary label={t("m_choosePdf")} onPress={pdf} />
      </View>
      {denied ? <Text role="alert" style={s.error}>{t("m_cameraDenied")}</Text> : null}
    </View>
  );
}

export interface Expiry {
  status: "expired" | "due" | "valid" | "none";
  daysLeft: number | null;
}
export function ExpiryText({ expiry: e }: { expiry: Expiry }) {
  const { t } = useSession();
  const word = e.status === "none" ? t("noExpiry") : t(e.status);
  const when = e.daysLeft === null ? "" : e.daysLeft === 0 ? ` · ${t("today")}` : ` · ${e.daysLeft < 0 ? t("daysAgo", { n: -e.daysLeft }) : t("daysLeft", { n: e.daysLeft })}`;
  const icon = { expired: "✕", due: "!", valid: "✓", none: "–" }[e.status];
  const tint = { expired: color.expired, due: color.due, valid: color.ok, none: color.sageStrong }[e.status];
  return <Text style={[s.strong, { color: tint }]}>{`${icon} ${word}${when}`}</Text>;
}

/** A label and its value on one line. */
export const Line = ({ label, value, strong }: { label: string; value: string; strong?: boolean }) => (
  <View style={s.line}>
    <Text style={[s.text, s.grow, strong && s.strong]}>{label}</Text>
    <Text style={[s.text, s.value, strong && s.strong]}>{value}</Text>
  </View>
);

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.ground },
  content: { padding: 16, paddingBottom: 48, gap: 12, width: "100%", maxWidth: 640, alignSelf: "center" },
  text: { fontSize: 16, lineHeight: 24, color: color.forest },
  muted: { fontSize: 15, color: color.sageStrong },
  strong: { fontSize: 17, lineHeight: 24, fontWeight: "700", color: color.forest },
  h1: { fontSize: 28, fontWeight: "700", color: color.forest },
  h2: { fontSize: 20, fontWeight: "700", color: color.forest, marginTop: 12 },
  link: { fontSize: 16, color: color.forest, textDecorationLine: "underline" },
  back: { minHeight: 48, justifyContent: "center", alignSelf: "flex-start" },
  card: { backgroundColor: color.surface, borderWidth: 1, borderColor: color.border, borderRadius: 8, padding: 16, gap: 8 },
  pressed: { opacity: 0.7 },
  button: { minHeight: 48, paddingHorizontal: 16, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: color.forest, backgroundColor: color.forest, alignItems: "center", justifyContent: "center" },
  secondary: { backgroundColor: color.surface },
  buttonText: { fontSize: 16, fontWeight: "600", color: color.surface, textAlign: "center" },
  error: { fontSize: 16, lineHeight: 24, color: color.expired },
  invalid: { borderColor: color.expired },
  loading: { margin: 32 },
  field: { gap: 8 },
  label: { fontSize: 16, fontWeight: "600", color: color.forest },
  input: { minHeight: 48, borderWidth: 1, borderColor: color.sageStrong, borderRadius: 8, paddingHorizontal: 12, fontSize: 16, backgroundColor: color.surface, color: color.forest },
  multiline: { minHeight: 96, paddingVertical: 12, textAlignVertical: "top" },
  center: { justifyContent: "center" },
  middle: { textAlign: "center" },
  options: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  option: { minHeight: 48, paddingHorizontal: 14, justifyContent: "center", borderWidth: 1, borderColor: color.sageStrong, borderRadius: 8, backgroundColor: color.surface },
  on: { backgroundColor: color.forest, borderColor: color.forest },
  onText: { color: color.surface },
  off: { color: color.sageStrong, textDecorationLine: "line-through" },
  check: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 48 },
  box: { width: 28, height: 28, borderWidth: 2, borderColor: color.forest, borderRadius: 6, alignItems: "center", justifyContent: "center" },
  row: { flexDirection: "row", alignItems: "center" },
  grow: { flex: 1 },
  step: { minWidth: 44, minHeight: 48, alignItems: "center", justifyContent: "center" },
  day: { flex: 1, minHeight: 44, alignItems: "center", justifyContent: "center", borderRadius: 8 },
  line: { flexDirection: "row", gap: 12, paddingVertical: 4 },
  value: { flexShrink: 1, textAlign: "right" },
});
