import { withFrom } from "@pol/contract/routes";
import type { MainProps, Source } from "@pol/ui";
import type { EventRole, EventSlotOwner } from "@pol-market/events";
import { AudioLines, ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import type { PodcastEvents } from "../model.ts";
import { stamp } from "./face.ts";
import "./recap.css";

/** What 播客 hands 活动's recap: the events it can cut an episode from. */
export interface PodcastEventFace {
  readonly hooks: { readonly events: Source<PodcastEvents> };
}

export type PodcastRecapProps = MainProps<PodcastEventFace, "podcast"> & EventSlotOwner;

const HOSTS: ReadonlySet<EventRole> = new Set(["host", "steward"]);

/** The address that opens 播客 on the episode cut from `event`; the ref may hold slashes, so it is the whole tail. */
export const eventEpisodeAddress = (event: string): `/${string}` => `/podcast/from-event/${encodeURIComponent(event)}`;

/** On 活动's recap, for its hosts, when the event has recordings they may read: cut them into an episode. */
export function PodcastRecap({ sub, phase, surface, role, from, useEvents, useCity, t }: PodcastRecapProps): ReactNode {
  const row = useEvents((x) => (x.loaded ? x.rows.get(sub) : undefined));
  const closed = useCity((c) => c.closed !== undefined);
  if (surface !== "recap" || phase !== "after" || !HOSTS.has(role) || !row || closed) return null;
  return (
    <a className="pc-ev-row" href={withFrom(eventEpisodeAddress(sub), from)}>
      <AudioLines size={18} aria-hidden="true" />
      <span className="pc-ev-t">
        <b>{t("用本场录音剪辑播客")}</b>
        <span>{t("{n} 段录音 · {length}", { n: row.takes, length: stamp(row.durationMs) })}</span>
      </span>
      <ChevronRight size={16} aria-hidden="true" />
    </a>
  );
}
