import type { MainProps, Source } from "@pol/ui";
import { type ReactNode, useId } from "react";
import type { ZutalkDesk } from "../model.ts";
import "./zutalk.css";

/** Dependencies injected into the `events.record` slot row. */
export interface EventRecordFace {
  readonly hooks: { readonly desk: Source<ZutalkDesk> };
}

type EventRecordProps = MainProps<EventRecordFace, "zutalk"> & {
  readonly sub: string;
};

/** Event management stage row linking to `/zutalk` via the `events.record` slot. */
export function EventRecordSlot({ t }: EventRecordProps): ReactNode {
  const id = useId();
  return (
    <a className="ev-mrow go zt-rec-row" href="/zutalk" aria-labelledby={`${id}t`} aria-describedby={`${id}s`}>
      <span className="ev-row-i zt-rec-i" aria-hidden="true">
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
      </span>
      <span className="ev-row-b">
        <b id={`${id}t`}>{t("ZuTalk", { $ctx: "manifest.name" })}</b>
        <span id={`${id}s`}>{t("实时字幕下载与社区录音额度分配", { $ctx: "manifest.about" })}</span>
      </span>
      <svg
        className="ev-row-go"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M9 6l6 6-6 6" />
      </svg>
    </a>
  );
}
