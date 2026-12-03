import { cell } from "@pol/app-kit";
import { shortName } from "@pol/contract/names";
import type { NameService } from "@pol/names";
import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { SolaRemote } from "../model.ts";
import { EmbassyChannels } from "./embassy.tsx";
import type { Names, SolaFace } from "./face.ts";
import { event, reader } from "./lib/remote.ts";
import { SolaPage } from "./page.tsx";
import { NewLine, PlaceVenue, ReviewRows, RowTag, TodayRows } from "./parts.tsx";
import { EventOut, EventPromote } from "./promote.tsx";
import { Section } from "./section.tsx";
import { solaStore } from "./store.ts";

export const inject = ["slots", "model.sola"];

const TICK = 30_000;

export function apply(ctx: Context): void {
  const model = ctx["model.sola"];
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
      connectWallet: model.connectWallet,
      requestCode: model.requestCode,
      login: model.login,
      logout: model.logout,
      retry: model.retry,
    },
    "sola",
  );

  const now = cell(Date.now());
  ctx.effect(() => {
    const timer = setInterval(() => now.set(Date.now()), TICK);
    return () => clearInterval(timer);
  }, "sola.now");

  const nameService = (): NameService | undefined => ctx.get("names", false) as NameService | undefined;
  const namesNow = (): Names => ({ of: (did) => nameService()?.of(did) ?? shortName(did) });
  const names = cell<Names>(namesNow());
  ctx.on("names/changed", () => names.set(namesNow()));

  const read = reader();

  const origin = globalThis.location?.origin ?? "";
  const face: SolaFace = {
    hooks: { layer: model.sources.layer, board: model.sources.board, now, names },
    ...acts,
    async take(c, list) {
      const full: SolaRemote[] = [];
      for (const x of list) {
        let y = x;
        try {
          const got = await event(x.id);
          if (got && !("gone" in got)) y = { ...x, ...got, group: got.group?.id ? got.group : x.group };
        } catch {}
        full.push(y);
      }
      return acts.take(c, full);
    },
    ...read,
    origin,
    host: globalThis.location?.host ?? "",
    ours: (url) => {
      try {
        return new URL(url).origin === origin;
      } catch {
        return false;
      }
    },
    async copy(text) {
      try {
        await globalThis.navigator.clipboard.writeText(text);
        return true;
      } catch {
        return false;
      }
    },
  };
  const store = solaStore();
  const sectionStore = solaStore();
  const channelsStore = solaStore();
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "sola", locale: "sola", store, inject: () => face }, SolaPage));

  ctx.slots.inject("events.out", () =>
    ctx.slots.register({ name: "events.out", id: "sola", order: 0, locale: "sola", inject: () => face }, EventOut),
  );
  ctx.slots.inject("events.promote", () =>
    ctx.slots.register({ name: "events.promote", id: "sola", order: 0, locale: "sola", inject: () => face }, EventPromote),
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
  ctx.slots.inject("embassy.channels", () =>
    ctx.slots.register(
      { name: "embassy.channels", id: "sola", order: 0, locale: "sola", store: channelsStore, inject: () => face },
      EmbassyChannels,
    ),
  );
}
