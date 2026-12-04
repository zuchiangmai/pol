import type { EntryProps, Source } from "@pol/ui";
import type { ReactNode } from "react";
import type { EventsSnap } from "../model.ts";

export interface CardFootprintFace {
  readonly hooks: {
    readonly events: Source<EventsSnap>;
  };
}

type CardFootprintProps = EntryProps<"card.sections", CardFootprintFace, never, "events">;

/** Renders an organizer's event count inside their Namecard Sheet (`"card.sections"`). */
export function CardEventFootprint({ did, useEvents, t }: CardFootprintProps): ReactNode {
  const count = useEvents((snap) => {
    let n = 0;
    for (const ev of snap.world.values()) {
      if (ev.state === "cancelled" || ev.review === "no") continue;
      if (ev.scope === "link" || ev.kind === "season") continue;
      const hosts = ev.hosts.length > 0 ? ev.hosts : [ev.host];
      if (hosts.includes(did)) n += 1;
    }
    return n;
  });
  if (count <= 0) return null;
  return (
    <div className="cd-footprint">
      <span>{t("{n, plural, one {Hosted # event in this city} other {Hosted # events in this city}}", { n: count })}</span>
    </div>
  );
}
