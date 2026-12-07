import { exportGuestsData } from "../../guests.ts";
import type { ActionOutcome, EventKey, EventsSnap } from "../../model.ts";
import type { T } from "../kit.ts";
import { STATUS } from "../parts.tsx";

export const KIND = (t: T): Readonly<Record<string, string>> => ({
  scan: t("Scan Code"),
  self: t("Self", { $ctx: "Check-in method: guests scan the on-site QR code to check in themselves" }),
  manual: t("Manual", { $ctx: "List: the host checked this person in manually" }),
  seen: t("Manual", { $ctx: "List: the host checked this person in manually" }),
});

export function exportGuests(
  t: T,
  snap: EventsSnap,
  key: EventKey,
  name: (who: string) => string,
): ActionOutcome<Readonly<{ name: string; text: string }>> {
  const out = exportGuestsData(snap, key, name, {
    headers: [t("Name"), t("Identity ID"), t("Status"), t("Signed up at"), t("Approved at"), t("Checked in at"), t("Check-in method")],
    status: STATUS(t),
    kind: KIND(t),
    untitled: t("No name"),
    filename: (title) => `${t("{title} guest list", { title })}.csv`,
  });
  if (!out.ok) return out;
  return { ok: true, data: { name: out.data.name, text: out.data.text } };
}
