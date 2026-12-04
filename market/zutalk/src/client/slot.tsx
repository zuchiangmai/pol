import { hostsEvent } from "@pol/app-kit";
import { withFrom } from "@pol/contract/routes";
import type { MainProps, Source } from "@pol/ui";
import type { EventSlotOwner } from "@pol-market/events";
import type { ReactNode } from "react";
import { DEFAULT_MICROS_PER_SECOND, effectiveLeftMicros, microsToHours, type ZutalkDesk } from "../model.ts";
import "./zutalk.css";

/** What the `events.toolbox` item is handed: the desk, and whether this device is a Mac (ZuTalk's desktop app is macOS only). */
export interface ZutalkToolFace {
  readonly hooks: { readonly desk: Source<ZutalkDesk> };
  onMac(): boolean;
}

export type ZutalkToolProps = MainProps<ZutalkToolFace, "zutalk"> & EventSlotOwner;

/** In the day's 更多工具 menu, for the event's hosts: live captions, with the person's quota and platform. */
export function ZutalkTool({ sub, surface, role, from, useDesk, useCity, onMac, t }: ZutalkToolProps): ReactNode {
  const ev = useDesk((d) => d.events.get(sub));
  const me = useDesk((d) => d.me);
  const leftMicros = useDesk((d) => effectiveLeftMicros(d));
  const rateMicros = useDesk((d) => d.liveQuota?.microsPerSecond ?? DEFAULT_MICROS_PER_SECOND);
  const closed = useCity((c) => c.closed !== undefined);
  if (surface !== "live" || !hostsEvent(role) || closed || !ev || me === "" || !ev.hosts.includes(me)) return null;
  const hours = Math.max(1, Math.round(microsToHours(leftMicros, 1, rateMicros)));
  const quota = leftMicros > 0 ? t("About {h} hours of quota", { h: hours }) : t("No caption quota yet");
  const where = onMac() ? "macOS" : t("Needs macOS");
  return (
    <a className="zt-tool" href={withFrom("/zutalk/client", from)} data-quota={leftMicros > 0 ? "" : undefined}>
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
      <span className="zt-tool-t">{t("Live captions")}</span>
      <span className="zt-tool-m">{`${quota} · ${where}`}</span>
    </a>
  );
}
