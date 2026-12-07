import { cell, unwrapOutcome } from "@pol/app-kit";
import { shortName } from "@pol/contract/names";
import type { NameService } from "@pol/names";
import { bindCommands, sentence } from "@pol/ui/helpers";
import type { DeskWidget } from "@pol/ui-widgets/model";
import type { Context } from "cordis";
import type { SolaRemote } from "../model.ts";
import type { Group, MemberGroup, Peeked } from "../pull.ts";
import { SolaCard, type SolaCardFace, SolaQuick, type SolaQuickFace } from "./card.tsx";
import { EmbassyChannels } from "./embassy.tsx";
import { type Names, type SolaFace, SolaPage } from "./page.tsx";
import { NewLine, PlaceVenue, ReviewRows, RowTag, TodayRows } from "./parts.tsx";
import { EventOut, EventPromote } from "./promote.tsx";
import { Section } from "./section.tsx";
import { solaStore } from "./store.ts";

export const inject = ["slots", "model.sola"];

const TICK = 30_000;
const KEEP = 5 * 60_000;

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

function fromRemoteOut(x: {
  readonly id: string;
  readonly title: string;
  readonly about: string;
  readonly start: number;
  readonly end?: number;
  readonly tz: string;
  readonly place: string;
  readonly venueId?: string;
  readonly url: string;
  readonly external: string;
  readonly host: string;
  readonly groupId: string;
  readonly groupName: string;
  readonly groupNickname: string;
  readonly series: string;
  readonly cancelled: boolean;
  readonly image: string;
  readonly plan?: number;
  readonly hosts: SolaRemote["hosts"];
  readonly full: boolean;
}): SolaRemote {
  return {
    id: x.id,
    title: x.title,
    about: x.about,
    start: x.start,
    end: x.end ?? null,
    tz: x.tz,
    place: x.place,
    ...(x.venueId !== undefined ? { venueId: x.venueId } : {}),
    url: x.url,
    external: x.external,
    host: x.host,
    group: { id: x.groupId, name: x.groupName, nickname: x.groupNickname },
    series: x.series,
    cancelled: x.cancelled,
    image: x.image,
    plan: x.plan ?? null,
    hosts: x.hosts,
    full: x.full,
  };
}

function fromGroupOut(g: {
  readonly id: string;
  readonly name: string;
  readonly nickname: string;
  readonly image: string;
  readonly publish: Group["publish"];
  readonly approval: boolean;
  readonly count?: number;
  readonly timezone: string;
  readonly venues: readonly { readonly id: string; readonly name: string }[];
  readonly tags: readonly string[];
}): Group {
  return {
    id: g.id,
    name: g.name,
    nickname: g.nickname,
    image: g.image,
    publish: g.publish,
    approval: g.approval,
    count: g.count ?? null,
    timezone: g.timezone,
    venues: g.venues,
    tags: g.tags,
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

  const groups = new Map<string, Promise<Group | null>>();
  const peeked = new Map<string, { readonly at: number; readonly p: Promise<Peeked | null> }>();
  const months = new Map<string, { readonly at: number; readonly p: Promise<readonly SolaRemote[]> }>();

  const readGroup = (id: string): Promise<Group | null> => {
    const had = groups.get(id);
    if (had) return had;
    const asked = unwrapOutcome(cmds.group({ id }))
      .then((out) => {
        if (!out.group) {
          groups.delete(id);
          return null;
        }
        return fromGroupOut(out.group);
      })
      .catch(() => {
        groups.delete(id);
        return null;
      });
    groups.set(id, asked);
    return asked;
  };

  const readBetween = async (gid: string, from: string, to: string, tags: readonly string[]): Promise<readonly SolaRemote[]> => {
    const fromMs = Date.parse(`${from}T00:00:00Z`);
    const toMs = Date.parse(`${to}T23:59:59Z`);
    const out = await unwrapOutcome(
      cmds.remoteEvents({
        group: gid,
        ...(Number.isFinite(fromMs) && Number.isFinite(toMs) ? { from: fromMs, to: toMs } : {}),
        ...(tags.length > 0 ? { tags: [...tags] } : {}),
      }),
    );
    return out.events.map(fromRemoteOut);
  };

  const origin = globalThis.location?.origin ?? "";
  const face: SolaFace = {
    hooks: { layer: model.sources.layer, board: model.sources.board, now, names },
    save: async (group, on) => {
      await unwrapOutcome(cmds.saveBoard({ group, on }));
    },
    choose: async (id, send) => {
      await unwrapOutcome(cmds.choose({ event: id, send }));
    },
    setRule: async (_c, patch) => {
      await unwrapOutcome(cmds.setRule(patch));
    },
    pick: async (e, on, extra) => {
      await unwrapOutcome(cmds.pick({ event: e.id, send: on, ...(extra ?? {}) }));
    },
    bindGroup: async (_c, group, account, via) => {
      await unwrapOutcome(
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
      await unwrapOutcome(cmds.bind({ on: false }));
    },
    follow: async (_c, group, on) => {
      await unwrapOutcome(cmds.follow({ group: group.id, name: group.name, nickname: group.nickname, on }));
    },
    unfollow: async (_c, f) => {
      await unwrapOutcome(cmds.follow({ group: f.group.id, name: f.group.name, nickname: f.group.nickname, on: false }));
    },
    skip: async (_c, ids) => {
      await unwrapOutcome(cmds.skip({ ids }));
    },
    take: async (_c, list) => {
      await unwrapOutcome(cmds.take({ events: list.map(toRemoteArg), enrich: true }));
      return true;
    },
    follow2: async (_c, fixes) => {
      await unwrapOutcome(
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
      await unwrapOutcome(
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
      await unwrapOutcome(cmds.setAuto({ group: f.group.id, name: f.group.name, nickname: f.group.nickname, on: false }));
    },
    linkAccount: async (_c, a, who) => {
      await unwrapOutcome(cmds.linkAccount({ accountId: a.id, who }));
    },
    unlinkAccount: async (_c, a) => {
      await unwrapOutcome(cmds.linkAccount({ accountId: a.id, unlink: true }));
    },
    connectWallet: async () => {
      const out = await unwrapOutcome(cmds.connectWallet({}));
      return { account: out.account ?? null };
    },
    requestCode: async (_c, email) => {
      await unwrapOutcome(cmds.requestCode({ email }));
    },
    login: async (_c, email, code) => {
      const out = await unwrapOutcome(cmds.login({ email, code }));
      return { account: out.account ?? null };
    },
    logout: async () => {
      await unwrapOutcome(cmds.logout({}));
    },
    retry: async (e, noVenue) => {
      await unwrapOutcome(cmds.retry({ event: e.id, ...(noVenue !== undefined ? { noVenue } : {}) }));
    },
    group: readGroup,
    searchGroups: async (q) => {
      const out = await unwrapOutcome(cmds.searchGroups({ query: q }));
      return out.groups.map(fromGroupOut);
    },
    accountGroups: async (account): Promise<readonly MemberGroup[]> => {
      if (!account) return [];
      const out = await unwrapOutcome(
        cmds.accountGroups({
          ...(account.id ? { id: account.id } : {}),
          ...(account.name ? { name: account.name } : {}),
        }),
      );
      return out.groups.map((g) => ({ ...fromGroupOut(g), role: g.role }));
    },
    upcoming: async (gid, tags) => {
      const out = await unwrapOutcome(cmds.remoteEvents({ group: gid, ...(tags.length > 0 ? { tags: [...tags] } : {}) }));
      return out.events.map(fromRemoteOut);
    },
    between: readBetween,
    month(gid, from, to, tags) {
      const k = `${gid}|${from}|${to}|${tags.join(",")}`;
      const hit = months.get(k);
      if (hit && Date.now() - hit.at < KEEP) return hit.p;
      const p = readBetween(gid, from, to, tags);
      p.catch(() => {
        if (months.get(k)?.p === p) months.delete(k);
      });
      months.set(k, { at: Date.now(), p });
      return p;
    },
    peek(id) {
      const hit = peeked.get(id);
      if (hit && Date.now() - hit.at < KEEP) return hit.p;
      const p = unwrapOutcome(cmds.peek({ id })).then((out): Peeked | null => {
        if (out.gone) return { id, gone: true };
        return out.event ? fromRemoteOut(out.event) : null;
      });
      p.catch(() => {});
      peeked.set(id, { at: Date.now(), p });
      return p;
    },
    tagsOf: async (gid) => {
      const g = await readGroup(gid);
      return g?.tags ? [...g.tags] : [];
    },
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

  const cardFace: SolaCardFace = { hooks: { layer: model.sources.layer } };
  const quickFace: SolaQuickFace = {
    hooks: { layer: model.sources.layer },
    retry: (e) => face.retry(e),
  };
  const widget: DeskWidget = {
    shape: "small",
    shapes: ["medium"],
    page: "admin",
    for: ["coordinator", "curator"],
    what: () => sentence("sola", "Social Layer connection and delivery health"),
  };
  ctx.slots.inject("desk.widget", () =>
    ctx.slots.register(
      {
        name: "desk.widget",
        id: "sola/status",
        label: () => sentence("sola", "Social Layer"),
        order: 30,
        locale: "sola",
        inject: () => ({ ...cardFace, widget }),
      },
      SolaCard,
    ),
  );
  ctx.slots.inject("desk.quick", () =>
    ctx.slots.register(
      {
        name: "desk.quick",
        id: "sola/status",
        locale: "sola",
        inject: () => quickFace,
      },
      SolaQuick,
    ),
  );
}
