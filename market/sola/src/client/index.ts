import { type ActionOutcome, cell } from "@pol/app-kit";
import { shortName } from "@pol/contract/names";
import type { NameService } from "@pol/names";
import { bindCommands } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { SolaRemote } from "../model.ts";
import { EmbassyChannels } from "./embassy.tsx";
import { event, reader } from "./lib/remote.ts";
import { type Names, type SolaFace, SolaPage } from "./page.tsx";
import { NewLine, PlaceVenue, ReviewRows, RowTag, TodayRows } from "./parts.tsx";
import { EventOut, EventPromote } from "./promote.tsx";
import { Section } from "./section.tsx";
import { solaStore } from "./store.ts";

export const inject = ["slots", "model.sola"];

const TICK = 30_000;

async function unwrap<T>(pending: Promise<ActionOutcome<T>>): Promise<T> {
  const res = await pending;
  if (res.ok) return res.data;
  throw new Error(res.error.messageKey);
}

function toRemoteArg(x: SolaRemote) {
  return {
    id: x.id,
    title: x.title,
    about: x.about,
    start: x.start,
    ...(x.end !== null ? { end: x.end } : {}),
    tz: x.tz,
    place: x.place,
    ...(x.venueId !== undefined ? { venueId: x.venueId } : {}),
    url: x.url,
    external: x.external,
    host: x.host,
    groupId: x.group.id,
    groupName: x.group.name,
    groupNickname: x.group.nickname,
    series: x.series,
    cancelled: x.cancelled,
    image: x.image,
    ...(x.plan !== null ? { plan: x.plan } : {}),
    hosts: x.hosts,
    full: x.full,
  };
}

export function apply(ctx: Context): void {
  const model = ctx["model.sola"];
  const cmds = bindCommands(model.commands, "sola");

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
    save: async (group, on) => {
      await unwrap(cmds.saveBoard({ group, on }));
    },
    choose: async (id, send) => {
      await unwrap(cmds.choose({ event: id, send }));
    },
    setRule: async (_c, patch) => {
      await unwrap(cmds.setRule(patch));
    },
    pick: async (e, on, extra) => {
      await unwrap(cmds.pick({ event: e.id, send: on, ...(extra ?? {}) }));
      return true;
    },
    bindGroup: async (_c, group, account, via) => {
      await unwrap(
        cmds.bind({
          group: group.id,
          name: group.name,
          nickname: group.nickname,
          on: true,
          ...(account ? { accountId: account.id, accountName: account.name } : {}),
          ...(via ? { via } : {}),
        }),
      );
    },
    unbindGroup: async () => {
      await unwrap(cmds.bind({ on: false }));
    },
    follow: async (_c, group, on) => {
      await unwrap(cmds.follow({ group: group.id, name: group.name, nickname: group.nickname, on }));
    },
    unfollow: async (_c, f) => {
      await unwrap(cmds.follow({ group: f.group.id, name: f.group.name, nickname: f.group.nickname, on: false }));
    },
    skip: async (_c, ids) => {
      await unwrap(cmds.skip({ ids }));
    },
    async take(_c, list) {
      const full: SolaRemote[] = [];
      for (const x of list) {
        let y = x;
        try {
          const got = await event(x.id);
          if (got && !("gone" in got)) y = { ...x, ...got, group: got.group?.id ? got.group : x.group };
        } catch {}
        full.push(y);
      }
      await unwrap(cmds.take({ events: full.map(toRemoteArg) }));
      return true;
    },
    follow2: async (_c, fixes) => {
      await unwrap(
        cmds.syncDrift({
          fixes: fixes.map(([e, d]) => ({
            event: e.id,
            ...(d.title !== undefined ? { title: d.title } : {}),
            ...(d.start !== undefined ? { start: d.start } : {}),
            ...(d.end === null ? { clearEnd: true } : d.end !== undefined ? { end: d.end } : {}),
            ...(d.place !== undefined ? { place: d.place } : {}),
            ...(d.tz !== undefined ? { tz: d.tz } : {}),
            ...(d.plan === null ? { clearPlan: true } : d.plan !== undefined ? { plan: d.plan } : {}),
            ...(d.image !== undefined ? { image: d.image } : {}),
            ...(d.srcHosts !== undefined ? { srcHosts: d.srcHosts } : {}),
            ...(d.cancelled === true ? { cancelled: true } : {}),
            ...(d.restore === true ? { restore: true } : {}),
          })),
        }),
      );
    },
    autoOn: async (_c, f, settings) => {
      await unwrap(
        cmds.setAuto({
          group: f.group.id,
          name: f.group.name,
          nickname: f.group.nickname,
          on: true,
          since: settings.since,
          tags: settings.tags,
          weekly: settings.weekly,
        }),
      );
    },
    autoOff: async (_c, f) => {
      await unwrap(cmds.setAuto({ group: f.group.id, name: f.group.name, nickname: f.group.nickname, on: false }));
    },
    linkAccount: async (_c, a, who) => {
      await unwrap(cmds.linkAccount({ accountId: a.id, who }));
    },
    unlinkAccount: async (_c, a) => {
      await unwrap(cmds.linkAccount({ accountId: a.id, unlink: true }));
    },
    connectWallet: async () => {
      const out = await unwrap(cmds.connectWallet({}));
      return { account: out.account ?? null };
    },
    requestCode: async (_c, email) => {
      await unwrap(cmds.requestCode({ email }));
    },
    login: async (_c, email, code) => {
      const out = await unwrap(cmds.login({ email, code }));
      return { account: out.account ?? null };
    },
    logout: async () => {
      await unwrap(cmds.logout({}));
    },
    retry: async (e, noVenue) => {
      await unwrap(cmds.retry({ event: e.id, ...(noVenue !== undefined ? { noVenue } : {}) }));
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
