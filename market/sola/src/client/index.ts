// Social Layer's interface plugin, as DeepSeek Harness writes one: it injects
// the slot registry and the model the door provides for the app, registers
// the app's own page under its name in `main`, and its parts in the places
// other apps leave for it, each under the name V0.2 filled. What touches the
// browser is here, in `apply`, not in a component (dsh's interface adapter;
// zumind 0160): reading Social Layer's public interface (its groups, their
// venues, tags and events: V0.2 read it from the page too), keeping what was
// read a while, the time told again every half minute, what people are
// called, and where this page is. The components are given them as sources
// and actions, and draw.

import { cell } from "@pol/app-kit";
import { shortName } from "@pol/contract/names";
import type { NameService } from "@pol/names";
import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { SolaRemote } from "../model.ts";
import type { Names, SolaFace } from "./face.ts";
import { event, reader } from "./lib/remote.ts";
import { SolaPage } from "./page.tsx";
import { EventOut, NewLine, PlaceVenue, ReviewRows, RowTag, TodayRows } from "./parts.tsx";
import { Section } from "./section.tsx";
import { solaStore } from "./store.ts";

export const inject = ["slots", "model.sola"];

/** How often the time is told again: what is over, and today. */
const TICK = 30_000;

export function apply(ctx: Context): void {
  const model = ctx["model.sola"];
  // What an action throws is in source words (app-kit refusal); it reaches the page in the person's.
  const acts = withSaid(
    {
      save: model.save,
      choose: model.choose,
      setRule: model.setRule,
      pick: model.pick,
      bindGroup: model.bindGroup,
      unbindGroup: model.unbindGroup,
      follow: model.follow,
      unfollow: model.unfollow,
      skip: model.skip,
      take: model.take,
      follow2: model.follow2,
      autoOn: model.autoOn,
      autoOff: model.autoOff,
      linkAccount: model.linkAccount,
      unlinkAccount: model.unlinkAccount,
      requestCode: model.requestCode,
      login: model.login,
      logout: model.logout,
      retry: model.retry,
    },
    "sola",
  );

  // The time, told again every half minute while the plugin is up.
  const now = cell(Date.now());
  ctx.effect(() => {
    const timer = setInterval(() => now.set(Date.now()), TICK);
    return () => clearInterval(timer);
  }, "sola.now");

  // What people are called: a new snapshot whenever the device learns a name.
  const nameService = (): NameService | undefined => ctx.get("names", false) as NameService | undefined;
  const namesNow = (): Names => ({ of: (did) => nameService()?.of(did) ?? shortName(did) });
  const names = cell<Names>(namesNow());
  ctx.on("names/changed", () => names.set(namesNow()));

  // Social Layer's public interface, with what was read kept while the plugin is up.
  const read = reader();

  const origin = globalThis.location?.origin ?? "";
  const face: SolaFace = {
    hooks: { layer: model.sources.layer, board: model.sources.board, now, names },
    ...acts,
    // An event in a list carries no about: each is read whole before it is taken in, and as listed where it cannot be.
    async take(c, list) {
      const full: SolaRemote[] = [];
      for (const x of list) {
        let y = x;
        try {
          const got = await event(x.id);
          if (got && !("gone" in got)) y = { ...x, ...got, group: got.group?.id ? got.group : x.group };
        } catch {
          /* taken in as listed */
        }
        full.push(y);
      }
      return acts.take(c, full);
    },
    ...read,
    origin,
    host: globalThis.location?.host ?? "",
    // pol's page is at one address (it learns no other, as V0.2's door told it): this one is ours.
    ours: (url) => {
      try {
        return new URL(url).origin === origin;
      } catch {
        return false;
      }
    },
  };
  const store = solaStore();
  const sectionStore = solaStore();
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "sola", locale: "sola", store, inject: () => face }, SolaPage));

  ctx.slots.inject("events.out", () =>
    ctx.slots.register({ name: "events.out", id: "sola", order: 0, locale: "sola", inject: () => face }, EventOut),
  );
  ctx.slots.inject("events.new", () =>
    ctx.slots.register({ name: "events.new", id: "sola", order: 0, locale: "sola", inject: () => face }, NewLine),
  );
  ctx.slots.inject("curate.review", () =>
    ctx.slots.register({ name: "curate.review", id: "sola", order: 0, locale: "sola", inject: () => face }, ReviewRows),
  );
  ctx.slots.inject("curate.row", () =>
    ctx.slots.register({ name: "curate.row", id: "sola", order: 0, locale: "sola", inject: () => face }, RowTag),
  );
  ctx.slots.inject("curate.place", () =>
    ctx.slots.register({ name: "curate.place", id: "sola", order: 0, locale: "sola", inject: () => face }, PlaceVenue),
  );
  ctx.slots.inject("curate.section", () =>
    ctx.slots.register({ name: "curate.section", id: "sola", order: 0, locale: "sola", store: sectionStore, inject: () => face }, Section),
  );
  ctx.slots.inject("embassy.today", () =>
    ctx.slots.register({ name: "embassy.today", id: "sola", order: 0, locale: "sola", inject: () => face }, TodayRows),
  );
}
