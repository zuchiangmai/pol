import { hostsEvent } from "@pol/app-kit";
import { withFrom } from "@pol/contract/routes";
import type { MainProps, Source } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import type { EventSlotOwner } from "@pol-market/events";
import { ChevronRight, Megaphone, NotebookPen } from "lucide-react";
import type { ReactNode } from "react";
import type { PostEvents } from "../model.ts";
import { eventDraftAddress } from "./route.ts";
import "@pol/ui-kit/kiln.css";

/** What 发布 hands 活动's places: the events it can write about. */
export interface PostEventFace {
  readonly hooks: { readonly events: Source<PostEvents> };
}

type PostEventProps = MainProps<PostEventFace, "post"> & EventSlotOwner;

/** In 活动's 宣发与分享 sheet before and on the day, for its hosts: write a warm-up post from the event. */
export function PostPromote({ sub, phase, surface, role, from, useEvents, useCity, t }: PostEventProps): ReactNode {
  const row = useEvents((x) => (x.loaded ? x.rows.get(sub) : undefined));
  const closed = useCity((c) => c.closed !== undefined);
  if (surface !== "prepare" || (phase !== "before" && phase !== "day") || !hostsEvent(role) || !row || row.cancelled || closed) return null;
  return (
    <a className="row-link" href={withFrom(eventDraftAddress(sub, "promote"), from)}>
      <Megaphone size={18} aria-hidden="true" />
      <span className="row-link-t">
        <b>{t("Write a warm-up post")}</b>
        <span>{t("Starts a draft from the event’s title, time and place. Nothing is sent until you confirm.")}</span>
      </span>
      <ChevronRight size={16} aria-hidden="true" />
    </a>
  );
}

/** On 活动's recap, for its hosts: a recap thread drafted from the materials anyone in the city may read. */
export function PostNext({ sub, phase, surface, role, from, useEvents, useCity, t }: PostEventProps): ReactNode {
  const row = useEvents((x) => (x.loaded ? x.rows.get(sub) : undefined));
  const closed = useCity((c) => c.closed !== undefined);
  if (surface !== "recap" || phase !== "after" || !hostsEvent(role) || !row || closed) return null;
  const n = row.materials.length;
  return (
    <a className="row-link" href={withFrom(eventDraftAddress(sub, "recap"), from)}>
      <NotebookPen size={18} aria-hidden="true" />
      <span className="row-link-t">
        <b>{t("Write a recap thread from this event’s materials")}</b>
        <span>
          {n > 0 ? t("Brings in {n} public materials", { n: fmt.number(n) }) : t("No public materials yet. Start from the title and time.")}
        </span>
      </span>
      <ChevronRight size={16} aria-hidden="true" />
    </a>
  );
}
