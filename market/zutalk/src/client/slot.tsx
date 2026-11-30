import { withFrom } from "@pol/contract/routes";
import type { MainProps, Source } from "@pol/ui";
import type { EventRole, EventSlotOwner } from "@pol-market/events";
import type { ReactNode } from "react";
import type { ZutalkDesk } from "../model.ts";
import { estimateHours } from "./page.tsx";
import "./zutalk.css";

/** What the `events.toolbox` item is handed: the desk, and whether this device is a Mac (ZuTalk's desktop app is macOS only). */
export interface ZutalkToolFace {
  readonly hooks: { readonly desk: Source<ZutalkDesk> };
  onMac(): boolean;
}

export type ZutalkToolProps = MainProps<ZutalkToolFace, "zutalk"> & EventSlotOwner;

const HOSTS: ReadonlySet<EventRole> = new Set(["host", "steward"]);

/** In the day's 更多工具 menu, for the event's hosts while ZuTalk is on: live captions, with the person's quota and platform. */
export function ZutalkTool({ sub, surface, role, from, useDesk, useCity, onMac, t }: ZutalkToolProps): ReactNode {
  const ev = useDesk((d) => d.events.get(sub));
  const me = useDesk((d) => d.me);
  const cents = useDesk((d) => d.mine.cents);
  const closed = useCity((c) => c.closed !== undefined);
  if (surface !== "live" || !HOSTS.has(role) || closed || !ev?.on || me === "" || !ev.hosts.includes(me)) return null;
  const quota = cents > 0 ? t("约 {h} 小时额度", { h: estimateHours(cents) }) : t("暂无字幕额度");
  const where = onMac() ? "macOS" : t("需在 macOS 上使用");
  return (
    <a className="zt-tool" href={withFrom("/zutalk", from)} data-quota={cents > 0 ? "" : undefined}>
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="9" y="3" width="6" height="11" rx="3" />
        <path d="M5 11a7 7 0 0 0 14 0" />
        <path d="M12 18v3" />
        <path d="M8 21h8" />
      </svg>
      <span className="zt-tool-t">{t("实时字幕")}</span>
      <span className="zt-tool-m">{`${quota} · ${where}`}</span>
    </a>
  );
}
