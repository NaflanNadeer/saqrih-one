import { STAFF_REQUEST_TYPES } from "@saqrih/types";
import { RequestTable, type StaffRequest } from "@/components/requests";
import { Denied, Flash, Row, Stack } from "@/components/ui";
import { getT } from "@/i18n/server";
import { api, load, requireWorkspace } from "@/lib/server";

/** A worker asks HR for a letter, a certificate or help, and follows it. */
export default async function MyRequests({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { base } = await requireWorkspace();
  const { t } = await getT();
  const q = await searchParams;
  const r = await load(() => api<{ items: StaffRequest[] }>(`${base}/self/requests`));
  if (r.denied) return <Denied t={t} />;
  return (
    <Stack>
      <h1>{t("myRequests")}</h1>
      <Flash t={t} flash={q.flash} error={q.error} />
      <section>
        <h2>{t("requestNew")}</h2>
        <form method="post" action="/actions/self/request" encType="multipart/form-data">
          <input type="hidden" name="back" value="/my/requests" />
          <Row>
            <label>
              {t("requestWhat")}
              <select name="type" required>
                {STAFF_REQUEST_TYPES.map((x) => (
                  <option key={x} value={x}>
                    {t(`request_${x}`)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t("requestDetails")}
              <textarea name="text" required maxLength={2000} rows={3} />
            </label>
            <label>
              {t("requestFile")}
              <input type="file" name="file" accept="image/jpeg,image/png,application/pdf" />
            </label>
            <label className="check">
              <input type="checkbox" name="urgent" value="true" /> {t("requestUrgent")}
            </label>
            <button>{t("requestSend")}</button>
          </Row>
        </form>
      </section>
      <RequestTable t={t} items={r.data.items} base="/my/requests" />
    </Stack>
  );
}
