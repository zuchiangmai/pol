import { resolveCityDid } from "@pol/app-kit";
import type { EntryProps, Source } from "@pol/ui";
import type { ReactNode } from "react";
import { ofCity } from "../helpers.ts";
import type { EventsSnap } from "../model.ts";

export interface CardFootprintFace {
  readonly hooks: {
    readonly events: Source<EventsSnap>;
  };
}

type CardFootprintProps = EntryProps<"card.sections", CardFootprintFace, never, "events">;

export function CardEventFootprint({ did, useEvents, t }: CardFootprintProps): ReactNode {
  const { talks, hosted } = useEvents((snap) => {
    const city = snap.city;
    let talks = 0;
    let hosted = 0;
    if (city) {
      const owner = resolveCityDid(city, did);
      const matches = (who: string) => resolveCityDid(city, who) === owner;
      for (const ev of snap.world.values()) {
        if (ev.state === "cancelled" || ev.kind === "season" || !ofCity(ev, city)) continue;
        if (ev.agenda.some((part) => part.by && matches(part.by))) talks += 1;
        if ((ev.hosts.length ? ev.hosts : [ev.host]).some(matches)) hosted += 1;
      }
    }
    return { talks, hosted };
  });
  if (!talks && !hosted) return null;
  return (
    <div className="cd-footprint">
      {talks > 0 && (
        <span>{t("{n, plural, one {Spoke at # event in this city} other {Spoke at # events in this city}}", { n: talks })}</span>
      )}
      {hosted > 0 && <span>{t("{n, plural, one {Hosted # event in this city} other {Hosted # events in this city}}", { n: hosted })}</span>}
    </div>
  );
}
