import { hostsEvent } from "@pol/app-kit";
import { withFrom } from "@pol/contract/routes";
import type { MainProps, Source } from "@pol/ui";
import type { EventSlotOwner } from "@pol-market/events";
import { AudioLines, ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import type { PodcastEvents } from "../model.ts";
import { stamp } from "./types.ts";
import "@pol/ui-kit/kiln.css";

export interface PodcastEventFace {
  readonly hooks: { readonly events: Source<PodcastEvents> };
}

type PodcastRecapProps = MainProps<PodcastEventFace, "podcast"> & EventSlotOwner;

export const eventEpisodeAddress = (event: string): `/${string}` => `/podcast/from-event/${encodeURIComponent(event)}`;

export function PodcastRecap({ sub, phase, surface, role, from, useEvents, useCity, t }: PodcastRecapProps): ReactNode {
  const row = useEvents((x) => (x.loaded ? x.rows.get(sub) : undefined));
  const closed = useCity((c) => c.closed !== undefined);
  if (surface !== "recap" || phase !== "after" || !hostsEvent(role) || !row || closed) return null;
  return (
    <a className="row-link" href={withFrom(eventEpisodeAddress(sub), from)}>
      <AudioLines size={18} aria-hidden="true" />
      <span className="row-link-t">
        <b>{t("Edit a podcast from this event's recordings")}</b>
        <span>{t("{n} recordings · {length}", { n: row.takes, length: stamp(row.durationMs) })}</span>
      </span>
      <ChevronRight size={16} aria-hidden="true" />
    </a>
  );
}
