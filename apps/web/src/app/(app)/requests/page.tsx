import { RequestTable, type StaffRequest } from "@/components/requests";
import { Denied, Stack } from "@/components/ui";
import { getT } from "@/i18n/server";
import { api, load, requireWorkspace } from "@/lib/server";

/** HR: what workers have asked for. */
export default async function Requests() {
  const { base } = await requireWorkspace();
  const { t } = await getT();
  const r = await load(() => Promise.all(["open", "closed"].map((s) => api<{ items: StaffRequest[] }>(`${base}/staff-requests?state=${s}`))));
  if (r.denied) return <Denied t={t} />;
  return (
    <Stack>
      <h1>{t("requests")}</h1>
      <RequestTable t={t} items={r.data[0]!.items} base="/requests" withName />
      <h2>{t("requestsClosed")}</h2>
      <RequestTable t={t} items={r.data[1]!.items} base="/requests" withName />
    </Stack>
  );
}
