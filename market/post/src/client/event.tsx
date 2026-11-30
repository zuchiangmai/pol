import { withFrom } from "@pol/contract/routes";
import type { MainProps, Source } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import type { EventRole, EventSlotOwner } from "@pol-market/events";
import { ChevronRight, Megaphone, NotebookPen } from "lucide-react";
import type { ReactNode } from "react";
import type { PostEvents } from "../model.ts";
import { eventDraftAddress } from "./route.ts";
import "./event.css";

/** What 发布 hands 活动's places: the events it can write about. */
export interface PostEventFace {
  readonly hooks: { readonly events: Source<PostEvents> };
}

export type PostEventProps = MainProps<PostEventFace, "post"> & EventSlotOwner;

const HOSTS: ReadonlySet<EventRole> = new Set(["host", "steward"]);

/** In 活动's 宣发与分享 sheet before and on the day, for its hosts: write a warm-up post from the event. */
export function PostPromote({ sub, phase, surface, role, from, useEvents, useCity, t }: PostEventProps): ReactNode {
  const row = useEvents((x) => (x.loaded ? x.rows.get(sub) : undefined));
  const closed = useCity((c) => c.closed !== undefined);
  if (surface !== "prepare" || (phase !== "before" && phase !== "day") || !HOSTS.has(role) || !row || row.cancelled || closed) return null;
  return (
    <a className="ps-ev-row" href={withFrom(eventDraftAddress(sub, "promote"), from)}>
      <Megaphone size={18} aria-hidden="true" />
      <span className="ps-ev-t">
        <b>{t("发预热帖")}</b>
        <span>{t("用活动的标题、时间和地点起一份草稿，确认后再发")}</span>
      </span>
      <ChevronRight size={16} aria-hidden="true" />
    </a>
  );
}

/** On 活动's recap, for its hosts: a recap thread drafted from the materials anyone in the city may read. */
export function PostNext({ sub, phase, surface, role, from, useEvents, useCity, t }: PostEventProps): ReactNode {
  const row = useEvents((x) => (x.loaded ? x.rows.get(sub) : undefined));
  const closed = useCity((c) => c.closed !== undefined);
  if (surface !== "recap" || phase !== "after" || !HOSTS.has(role) || !row || closed) return null;
  const n = row.materials.length;
  return (
    <a className="ps-ev-row" href={withFrom(eventDraftAddress(sub, "recap"), from)}>
      <NotebookPen size={18} aria-hidden="true" />
      <span className="ps-ev-t">
        <b>{t("用本场资料写复盘连帖")}</b>
        <span>{n > 0 ? t("带入 {n} 件可公开的资料", { n: fmt.number(n) }) : t("本场还没有可公开的资料，先从标题和时间写起")}</span>
      </span>
      <ChevronRight size={16} aria-hidden="true" />
    </a>
  );
}
