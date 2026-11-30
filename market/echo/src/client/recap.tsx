import { withFrom } from "@pol/contract/routes";
import type { MainProps } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import type { EventRole, EventSlotOwner } from "@pol-market/events";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import type { EchoFace } from "./face.ts";
import "./recap.css";

export type EchoRecapProps = MainProps<EchoFace, "echo"> & EventSlotOwner;

const HOSTS: ReadonlySet<EventRole> = new Set(["host", "steward"]);

/** On the event's recap, for its hosts: one line of what the event set going in and out of the city, and the way to the full report. */
export function EchoRecapLine({ sub, phase, surface, role, from, useRecap, t }: EchoRecapProps): ReactNode {
  const row = useRecap((r) => (r.loaded ? r.rows.get(sub) : undefined));
  if (phase !== "after" || surface !== "recap" || !HOSTS.has(role) || !row) return null;
  return (
    <div className="ec-recap">
      <b className="ec-recap-h">{t("传播回声")}</b>
      <span className="ec-recap-m">
        <b>{fmt.number(row.inCity)}</b>
        <span>{t("城内衍生")}</span>
      </span>
      <span className="ec-recap-m">
        <b>{fmt.number(row.outside)}</b>
        <span>{t("城外提及")}</span>
      </span>
      {row.pending > 0 ? <span className="ec-recap-wait">{t("待确认 {n}", { n: row.pending })}</span> : null}
      <a className="ec-recap-a" href={withFrom(`/echo/e/${encodeURIComponent(sub)}`, from)}>
        {t("完整报告")}
        <ChevronRight size={16} aria-hidden="true" />
      </a>
    </div>
  );
}
