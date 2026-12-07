import { cell } from "@pol/app-kit";
import { appWords } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act, createElement, type FunctionComponent } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { SolaFace } from "../../src/client/page.tsx";
import { solaStore } from "../../src/client/store.ts";
import type { SolaBoard, SolaEvent, SolaFollow, SolaHost, SolaLayer, SolaPicks, SolaRemote, SolaStatus } from "../../src/model.ts";
import type { Group, MemberGroup, Peeked, Publish } from "../../src/pull.ts";
import * as data from "./data.ts";

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | undefined => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Json) : undefined);
const str = (v: unknown): string => (typeof v === "string" || typeof v === "number" ? String(v) : "");
const WEB = "https://sola.day";

function fixtureGroup(g: Json): Group {
  const can = g.can_publish_event;
  return {
    id: str(g.id),
    name: str(g.name),
    nickname: str(g.nickname || g.name),
    image: typeof g.image_url === "string" ? g.image_url : "",
    publish: can === "everyone" || can === "member" || can === "manager" ? (can as Publish) : can ? "member" : "everyone",
    approval: g.require_event_approval === true,
    count: typeof g.events_count === "number" ? g.events_count : null,
    timezone: typeof g.timezone === "string" ? g.timezone : "",
    venues: Array.isArray(g.venues)
      ? g.venues
          .map(obj)
          .filter((v): v is Json => Boolean(v?.id) && !v?.archived)
          .map((v) => ({ id: str(v.id), name: str(v.title || v.name) }))
      : [],
    tags: Array.isArray(g.event_tag_list) ? g.event_tag_list.filter((x): x is string => typeof x === "string") : [],
  };
}

function fixtureEvent(raw: unknown): SolaRemote | null {
  const x = obj(raw);
  if (!x || !str(x.id)) return null;
  const start = typeof x.start_time === "string" ? Date.parse(x.start_time) : Number.NaN;
  if (!Number.isFinite(start)) return null;
  const end = typeof x.end_time === "string" ? Date.parse(x.end_time) : Number.NaN;
  const g = obj(x.group);
  const owner = obj(x.owner);
  const venue = obj(x.venue);
  const roles = Array.isArray(x.event_roles) ? x.event_roles.map(obj).filter((r): r is Json => Boolean(r)) : [];
  const hosts: SolaHost[] = [];
  if (owner) {
    hosts.push({
      id: str(owner.id),
      name: str(owner.nickname || owner.name),
      image: str(owner.image_url),
      url: str(owner.id) ? `${WEB}/profile/${encodeURIComponent(str(owner.id))}` : "",
      own: true,
    });
  }
  for (const r of roles) {
    if (r.role === "co_host" && r.item_type === "User") {
      const id = str(r.item_id);
      hosts.push({ id, name: str(r.display_name), image: str(r.image_url), url: `${WEB}/profile/${encodeURIComponent(id)}` });
    }
  }
  return {
    id: str(x.id),
    title: str(x.title),
    about: typeof x.content === "string" ? x.content : "",
    start,
    end: Number.isFinite(end) && end > start ? end : null,
    tz: typeof x.timezone === "string" && x.timezone ? x.timezone : "UTC",
    place: str(venue?.name || venue?.title),
    url: `${WEB}/event/detail/${encodeURIComponent(str(x.id))}`,
    external: typeof x.external_url === "string" ? x.external_url : "",
    host: str(owner?.nickname || owner?.name),
    group: { id: str(g?.id), name: str(g?.name), nickname: str(g?.nickname || g?.name) },
    series: x.recurring_id ? str(x.recurring_id) : "",
    cancelled: x.status === "cancelled",
    image: typeof x.image_url === "string" ? x.image_url : "",
    plan: typeof x.max_participant === "number" ? x.max_participant : null,
    hosts,
    full: Array.isArray(x.event_roles),
  };
}

export function fixtureReader(): Pick<
  SolaFace,
  "group" | "searchGroups" | "accountGroups" | "upcoming" | "between" | "month" | "peek" | "tagsOf"
> {
  const group = async (id: string): Promise<Group | null> => {
    const raw = obj(data.answer(`/groups/${encodeURIComponent(id)}`));
    return raw ? fixtureGroup(raw) : null;
  };
  const listEvents = async (path: string): Promise<readonly SolaRemote[]> => {
    const raw = obj(data.answer(path));
    if (!raw || !Array.isArray(raw.data)) throw new Error("unavailable");
    return raw.data.map(fixtureEvent).filter((x): x is SolaRemote => x !== null);
  };
  return {
    group,
    searchGroups: async (q) => {
      const raw = obj(data.answer(`/search?keyword=${encodeURIComponent(q)}`));
      const gs = Array.isArray(raw?.groups)
        ? raw.groups
            .map(obj)
            .filter((g): g is Json => Boolean(g?.id))
            .map(fixtureGroup)
        : [];
      return gs;
    },
    accountGroups: async (account): Promise<readonly MemberGroup[]> => {
      for (const key of [account?.id, account?.name]) {
        if (!key) continue;
        const raw = data.answer(`/users/${encodeURIComponent(key)}/groups`);
        if (!Array.isArray(raw)) continue;
        return raw
          .map(obj)
          .filter((m): m is Json => Boolean(m && obj(m.group)?.id))
          .map((m) => ({ ...fixtureGroup(obj(m.group) as Json), role: typeof m.role === "string" ? m.role : "member" }));
      }
      return [];
    },
    upcoming: async (gid) => listEvents(`/events?group_id=${encodeURIComponent(gid)}&collection=upcoming`),
    between: async (gid, from, to) =>
      listEvents(`/events?group_id=${encodeURIComponent(gid)}&start_date=${encodeURIComponent(from)}&end_date=${encodeURIComponent(to)}`),
    month: async (gid, from, to) =>
      listEvents(`/events?group_id=${encodeURIComponent(gid)}&start_date=${encodeURIComponent(from)}&end_date=${encodeURIComponent(to)}`),
    peek: async (id): Promise<Peeked | null> => {
      const raw = data.answer(`/events/${encodeURIComponent(id)}`);
      return raw ? fixtureEvent(raw) : null;
    },
    tagsOf: async (gid) => (await group(gid))?.tags ?? [],
  };
}

export async function answered(url: string | URL | Request): Promise<Response> {
  const got = data.answer(String(url).replace("https://api.sola.day/api/v1", ""));
  return got === undefined
    ? new Response("{}", { status: 500 })
    : new Response(JSON.stringify(got), { status: 200, headers: { "content-type": "application/json" } });
}

export interface Shape {
  readonly me?: string;
  readonly bound?: boolean;
  readonly status?: SolaStatus | null;
  readonly picks?: Partial<SolaPicks>;
  readonly served?: boolean;
  readonly events?: Readonly<Record<string, Partial<SolaEvent>>>;
  readonly follows?: readonly SolaFollow[];
  readonly spaces?: readonly { readonly id: string; readonly name: string }[];
}

export function layerOf(shape: Shape = {}): SolaLayer {
  const me = shape.me ?? data.ME;
  const picks = new Map<string, SolaPicks>();
  if (shape.picks)
    for (const e of data.EVENTS) picks.set(e.id, { host: null, city: null, venue: null, kind: null, pending: false, ...shape.picks });
  return {
    city: { ...data.CITY },
    me,
    reviewer: (data.REVIEWERS as readonly string[]).includes(me),
    coordinator: me === data.ME,
    reviewers: new Set(data.REVIEWERS),
    residents: [...data.RESIDENTS],
    served: shape.served ?? true,
    events: new Map(data.EVENTS.map((e) => [e.id, { ...e, ...shape.events?.[e.id] }])),
    bind: shape.bound === false ? null : data.BIND,
    rule: data.RULE,
    picks,
    follows: shape.follows ?? data.FOLLOWS,
    skips: data.SKIPS,
    autos: data.AUTOS,
    accounts: data.ACCOUNTS,
    status: shape.status === undefined ? data.STATUS : shape.status,
    ...(shape.spaces ? { spaces: shape.spaces } : {}),
  };
}

export function faceOf(shape: Shape = {}, board: SolaBoard = { may: true, served: true, read: null }, asked: unknown[][] = []): SolaFace {
  const note =
    (name: string, answer: unknown = undefined) =>
    async (...args: unknown[]) => {
      asked.push([name, ...args]);
      return answer as never;
    };
  return {
    hooks: { layer: cell(layerOf(shape)), board: cell(board), now: cell(data.NOW), names: cell({ of: data.nameOf }) },
    save: note("save"),
    choose: note("choose"),
    setRule: note("setRule"),
    pick: note("pick", true),
    bindGroup: note("bindGroup"),
    unbindGroup: note("unbindGroup"),
    follow: note("follow"),
    unfollow: note("unfollow"),
    skip: note("skip"),
    take: note("take", true),
    follow2: note("follow2"),
    autoOn: note("autoOn"),
    autoOff: note("autoOff"),
    linkAccount: note("linkAccount"),
    unlinkAccount: note("unlinkAccount"),
    connectWallet: note("connectWallet", {
      account: { id: "9", name: "pol-7e5f4552", address: "0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf" },
    }),
    requestCode: note("requestCode"),
    login: note("login", { account: { id: "9", name: "city-account" } }),
    logout: note("logout"),
    retry: note("retry"),
    ...fixtureReader(),
    origin: globalThis.location?.origin ?? "",
    host: globalThis.location?.host ?? "",
    ours: (url) => {
      try {
        return new URL(url).origin === globalThis.location?.origin;
      } catch {
        return false;
      }
    },
    copy: note("copy", true),
  };
}

let roots: Root[] = [];
export async function unmount(): Promise<void> {
  for (const root of roots) await act(async () => root.unmount());
  roots = [];
}

export const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 25)));
};

export async function draw(
  C: FunctionComponent<never>,
  face: SolaFace,
  props: Record<string, unknown>,
  toast: (text: string, bad?: boolean) => void = () => {},
): Promise<HTMLElement> {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  const { hooks, ...rest } = face;
  const kit = standardKit({
    useCity: hookOf({ did: data.CITY.id, name: data.CITY.name, loaded: true, resident: true, roles: [] }),
    useApps: hookOf([{ id: "s", name: "sola", title: "Social Layer", publisher: "pol", enabled: true }]),
    useName: ((did: string, pick?: (v: string) => unknown) => (pick ? pick(data.nameOf(did)) : data.nameOf(did))) as ReturnType<
      typeof standardKit
    >["useName"],
    toast,
  });
  const store = solaStore().create();
  const given = {
    ...kit,
    ...rest,
    useLayer: hookOf(hooks.layer),
    useBoard: hookOf(hooks.board),
    useNow: hookOf(hooks.now),
    useNames: hookOf(hooks.names),
    useStore: hookOf(store),
    actions: store.actions,
    sub: "",
    t: appWords("sola"),
    ...props,
  };
  await act(async () => root.render(createElement(C as FunctionComponent<Record<string, unknown>>, given)));
  await settle();
  return box;
}
