// sola: the city's account on Social Layer (sola.day), as V0.2 kept it
// (ARCHITECTURE.md "Kernel and default plugins" 7). A coordinator signs the city in with
// an email and the code Social Layer sends to it; the host keeps the token in
// its own data folder (sola/<city>.json, readable only by the host), never in
// a record and never in an answer. Coordinators and curators then send the
// city's events to a Social Layer group, change them and cancel them;
// residents read a group's events. A refused token marks the account broken
// until a coordinator signs in again.
//
// With `auto` on, the host also runs the automatic intake (sola-intake.ts,
// V0.2's solaauto.py): every `pullMs` it takes in the events of the groups a
// reviewer handed to the city (sola/auto), signed by the city, and follows
// them; a grant counts by the office its signer held when signing it. It
// reads Social Layer's public listing and needs no Social Layer key.
// Sending the city's events out stays with the devices of reviewers
// (market/sola layer.ts).
//
//   sola/state   {} → { on, broken, account? }
//   sola/code    { email } → {}                         (coordinators)
//   sola/login   { email, code } → { account }          (coordinators)
//   sola/logout  {} → {}                                (coordinators)
//   sola/push    { group, event, id? } → { id, url, status }   (coordinators, curators)
//   sola/cancel  { id } → {}                            (coordinators, curators)
//   sola/pull    { group?, from?, to? } → { events }

import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { field, fields } from "@pol/boot/config";
import { description } from "@pol/contract/svc/sola";
import { heldAt, type ValueMap } from "@pol/zu";
import type { Context } from "cordis";
import { type Provider, provider, SvcFailure } from "../svc.ts";
import { currentRecords, fileIntakeStore, intake, type SolaReader } from "./sola-intake.ts";
import { asObject, isWho, operatedCity, ProviderError, providerJson, timedFetch, type Who, whoField } from "./svc-kit.ts";

export const name = "sola";
export const inject = ["svc", "cities", "records"];

export interface Config {
  /** Social Layer's API. */
  readonly base: string;
  /** Social Layer's site, for the links to an event. */
  readonly web: string;
  /** Who may read the city's state and pull events. */
  readonly who: Who;
  readonly timeoutMs: number;
  /** The automatic intake (sola-intake.ts): off unless the city's patch turns it on. */
  readonly auto: boolean;
  /** How often the intake runs a round (V0.2's SIBIAN_SOLA_PULL: ten minutes). */
  readonly pullMs: number;
  /** The most events the intake takes in a round; the rest come in the next (V0.2's MAX_NEW). */
  readonly maxNew: number;
}

export const Config = fields<Config>({
  base: field.string("https://api.sola.day/api/v1"),
  web: field.string("https://sola.day"),
  who: whoField("resident"),
  timeoutMs: field.integer(1_000, 120_000, 20_000),
  auto: field.boolean(false),
  pullMs: field.integer(60_000, 86_400_000, 600_000),
  maxNew: field.integer(1, 500, 60),
});

/** The kinds of event Social Layer takes (V0.2's KINDS). */
export const KINDS: readonly string[] = [
  "talk",
  "panel",
  "workshop",
  "activity",
  "seminar",
  "conference",
  "meetup",
  "networking",
  "training",
  "exhibition",
  "other",
  "hackathon",
  "demoday",
  "social",
  "openmic",
  "wellness",
];

export interface Account {
  id: string;
  name: string;
}

export interface SolaEvent {
  id: string;
  title: string;
  about: string;
  start: number;
  end?: number;
  tz: string;
  place: string;
  url: string;
  image: string;
  status?: string;
}

/** Social Layer's API as the service uses it. Each call throws ProviderError when Social Layer says no. */
export interface SolaApi {
  requestCode(email: string): Promise<void>;
  verifyCode(email: string, code: string): Promise<{ token: string; account: Account }>;
  create(token: string, event: Record<string, unknown>): Promise<{ id: string; status: string }>;
  update(token: string, id: string, event: Record<string, unknown>): Promise<{ id: string; status: string }>;
  cancel(token: string, id: string): Promise<void>;
  list(query: { group: string; from?: number; to?: number }): Promise<SolaEvent[]>;
}

const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const data = (j: unknown) => asObject(j)?.data ?? j;

/** Seconds-precision ISO time, as Social Layer takes it. */
function iso(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** A Social Layer event as the service gives it. */
export function eventOf(v: unknown, web: string): SolaEvent | undefined {
  const e = asObject(v);
  if (!e) return undefined;
  const id = str(e.id);
  const start = Date.parse(str(e.start_time));
  if (!id || !Number.isFinite(start)) return undefined;
  const end = Date.parse(str(e.end_time));
  const venue = asObject(e.venue);
  const place = asObject(e.place);
  return {
    id,
    title: str(e.title).slice(0, 120),
    about: str(e.content).slice(0, 4000),
    start,
    ...(Number.isFinite(end) && end > start ? { end } : {}),
    tz: str(e.timezone) || "UTC",
    place: (str(venue?.title) || str(venue?.name) || str(place?.name) || str(e.location)).slice(0, 200),
    url: `${web.replace(/\/$/, "")}/event/detail/${id}`,
    image: str(e.image_url),
    ...(e.status ? { status: str(e.status) } : {}),
  };
}

/** Social Layer's HTTP API, as V0.2's sola_api.py called it. */
export function solaApi(base: string, web: string, timeoutMs: number, fetcher: typeof fetch = fetch): SolaApi & SolaReader {
  const P = "Social Layer";
  const call = async (method: string, path: string, body?: unknown, token?: string) => {
    const headers: Record<string, string> = { accept: "application/json", "user-agent": "pol (+https://github.com/zuzalu-city)" };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await timedFetch(
      P,
      fetcher,
      `${base.replace(/\/$/, "")}${path}`,
      { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) },
      timeoutMs,
    );
    return providerJson(P, res);
  };
  const written = (j: unknown) => {
    const e = asObject(data(j));
    const id = str(e?.id);
    if (!id) throw new ProviderError(P, 502, "the answer has no event id");
    return { id, status: str(e?.status) || "published" };
  };
  const listRaw: SolaReader["listRaw"] = async ({ group, from, to, tags = [] }) => {
    const out: unknown[] = [];
    let page = 1;
    // V0.2 followed meta.next_page for at most ten pages of 200.
    for (let n = 0; n < 10; n++) {
      const q = new URLSearchParams({ group_id: group, limit: "200", page: String(page) });
      if (from !== undefined && to !== undefined) {
        q.set("start_date", iso(from).slice(0, 10));
        q.set("end_date", iso(to).slice(0, 10));
      } else q.set("collection", "upcoming");
      for (const tag of tags) q.append("tags[]", tag);
      const j = await call("GET", `/events?${q}`);
      const list = data(j);
      out.push(...(Array.isArray(list) ? list : []));
      const next = Number(asObject(asObject(j)?.meta)?.next_page);
      if (!Number.isInteger(next) || next <= page) break;
      page = next;
    }
    return out;
  };
  return {
    async requestCode(email) {
      await call("POST", "/auth/request_code", { email });
    },
    async verifyCode(email, code) {
      const j = asObject(data(await call("POST", "/auth/verify_code", { email, code })));
      const token = str(j?.token);
      if (!token) throw new ProviderError(P, 502, "no token");
      const user = asObject(j?.user);
      return { token, account: { id: str(user?.id), name: str(user?.name) || str(user?.email) } };
    },
    async create(token, event) {
      return written(await call("POST", "/events", { event }, token));
    },
    async update(token, id, event) {
      return written(await call("PATCH", `/events/${encodeURIComponent(id)}`, { event }, token));
    },
    async cancel(token, id) {
      await call("DELETE", `/events/${encodeURIComponent(id)}`, undefined, token);
    },
    async list(query) {
      const out: SolaEvent[] = [];
      const seen = new Set<string>();
      for (const v of await listRaw(query)) {
        const e = eventOf(v, web);
        if (e && !seen.has(e.id)) {
          seen.add(e.id);
          out.push(e);
        }
      }
      return out;
    },
    listRaw,
    async get(id) {
      return data(await call("GET", `/events/${encodeURIComponent(id)}?include_participants=false`));
    },
  };
}

/** What the host keeps about the city's account: in a file only the host reads. */
export interface Credentials {
  token: string;
  account: Account;
  at: number;
  broken: boolean;
}

export interface CredentialStore {
  read(): Credentials | undefined;
  write(c: Credentials | undefined): void;
}

/** The city's credentials in `<dir>/<city>.json`, mode 0600. */
export function fileCredentials(dir: string, city: string): CredentialStore {
  const file = join(dir, `${city.replace(/[^A-Za-z0-9._-]/g, "_")}.json`);
  return {
    read() {
      if (!existsSync(file)) return undefined;
      try {
        return JSON.parse(readFileSync(file, "utf8")) as Credentials;
      } catch {
        return undefined;
      }
    },
    write(c) {
      if (c === undefined) {
        rmSync(file, { force: true });
        return;
      }
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(file, `${JSON.stringify(c)}\n`, { mode: 0o600 });
      chmodSync(file, 0o600);
    },
  };
}

/** The city's Social Layer login as the host keeps it: `<root>/sola/<city>.json`, `root` being the records row's data folder. */
export function solaCredentials(root: string, city: string): CredentialStore {
  return fileCredentials(join(root, "sola"), city);
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const CODE = /^\w{4,12}$/;
const GROUP = /^[\w.:-]{1,80}$/;
const IMAGE = /^https:\/\/datastore\.sola\.day\/[^\s\\"'<>]{1,470}$/;

export interface SolaOptions {
  config: Config;
  api: SolaApi;
  credentials: CredentialStore;
  is(asker: string | undefined, who: Who): boolean;
  now?: () => number;
}

/** Social Layer's failure as the caller hears it: what it refused, or busy. A refused token (401 on a call that sends it) breaks the account. */
function failure(err: unknown, onRefusedToken?: () => void): SvcFailure {
  if (err instanceof SvcFailure) return err;
  if (!(err instanceof ProviderError)) return new SvcFailure("busy", "Social Layer failed");
  if (err.status === 401 && onRefusedToken) {
    onRefusedToken();
    return new SvcFailure("busy", "Social Layer refused the city's sign-in; a coordinator signs in again");
  }
  if ([400, 401, 403, 404, 422].includes(err.status)) return new SvcFailure("refused", `Social Layer did not take it: ${err.said}`.trim());
  if (err.status === 0) return new SvcFailure("busy", "cannot reach Social Layer");
  return new SvcFailure("busy", `Social Layer failed (${err.status})`);
}

/** An event in Social Layer's form, from a push's input. */
export function solaEvent(input: ValueMap, group: string | undefined): Record<string, unknown> {
  const start = Number(input.start);
  const end = input.end === undefined ? start + 3 * 3_600_000 : Number(input.end);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end <= start)
    throw new SvcFailure("bad", "the event ends after it starts");
  const kind = typeof input.kind === "string" && KINDS.includes(input.kind) ? input.kind : "other";
  const out: Record<string, unknown> = {
    title: (typeof input.title === "string" && input.title.trim()) || "Untitled",
    content: typeof input.about === "string" ? input.about : "",
    start_time: iso(start),
    end_time: iso(end),
    timezone: typeof input.tz === "string" && input.tz ? input.tz : "UTC",
    kind,
    status: "published",
  };
  if (typeof input.url === "string" && /^https?:\/\//.test(input.url)) out.external_url = input.url;
  if (typeof input.venue === "string" && input.venue) out.venue_id = input.venue;
  if (typeof input.image === "string" && IMAGE.test(input.image)) out.image_url = input.image;
  if (group !== undefined) Object.assign(out, { group_id: group, visibility: "normal" });
  return out;
}

/** The sola service as a provider for zu-svc. */
export function solaProvider(opts: SolaOptions): Provider {
  const { config, api, credentials, is } = opts;
  const now = opts.now ?? Date.now;
  const need = (asker: string | undefined, ...who: Who[]) => {
    if (!who.some((w) => is(asker, w))) throw new SvcFailure("deny", `only ${who.join(" and ")}s may do this`);
  };
  const token = (): string => {
    const c = credentials.read();
    if (!c) throw new SvcFailure("busy", "the city is not signed in to Social Layer; a coordinator signs in");
    if (c.broken) throw new SvcFailure("busy", "Social Layer refused the city's sign-in; a coordinator signs in again");
    return c.token;
  };
  const broken = () => {
    const c = credentials.read();
    if (c) credentials.write({ ...c, broken: true });
  };
  const calls = provider(
    description,
    {
      async state() {
        const c = credentials.read();
        return c ? { on: true, broken: c.broken, account: { ...c.account } } : { on: false, broken: false };
      },
      async code(input, ctx) {
        need(ctx.asker, "coordinator");
        if (!EMAIL.test(input.email)) throw new SvcFailure("bad", "not an email");
        await api.requestCode(input.email);
        return {};
      },
      async login(input, ctx) {
        need(ctx.asker, "coordinator");
        if (!EMAIL.test(input.email)) throw new SvcFailure("bad", "not an email");
        if (!CODE.test(input.code)) throw new SvcFailure("bad", "not a code");
        const { token: t, account } = await api.verifyCode(input.email, input.code);
        credentials.write({ token: t, account, at: now(), broken: false });
        return { account: { ...account } };
      },
      async logout(_input, ctx) {
        need(ctx.asker, "coordinator");
        credentials.write(undefined);
        return {};
      },
      async push(input, ctx) {
        need(ctx.asker, "coordinator", "curator");
        const group = input.group;
        if (!GROUP.test(group)) throw new SvcFailure("bad", "not a group id");
        const id = typeof input.id === "string" && input.id !== "" ? input.id : undefined;
        const event = solaEvent(input.event, id === undefined ? group : undefined);
        const t = token();
        const done = id === undefined ? await api.create(t, event) : await api.update(t, id, event);
        return { id: done.id, url: `${config.web.replace(/\/$/, "")}/event/detail/${done.id}`, status: done.status };
      },
      async cancel(input, ctx) {
        need(ctx.asker, "coordinator", "curator");
        await api.cancel(token(), input.id);
        return {};
      },
      async pull(input, ctx) {
        need(ctx.asker, config.who, "coordinator");
        const group = input.group;
        if (!GROUP.test(group)) throw new SvcFailure("bad", "not a group id");
        const from = input.from === undefined ? undefined : Number(input.from);
        const to = input.to === undefined ? undefined : Number(input.to);
        if ((from === undefined) !== (to === undefined) || (from !== undefined && to !== undefined && to < from))
          throw new SvcFailure("bad", "give from and to together, from first");
        const events = await api.list({ group, ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }) });
        return { events: events.map((e) => ({ ...e })) };
      },
    },
    (asker) => is(asker, config.who) || is(asker, "coordinator"),
  );
  return {
    ...calls,
    // Only a call made with the token can find it refused.
    call: (call, input, ctx) =>
      calls.call(call, input, ctx).catch((err: unknown) => {
        throw failure(err, call === "push" || call === "cancel" ? broken : undefined);
      }),
  };
}

export function apply(ctx: Context, config: Config): void {
  const city = operatedCity(ctx, name);
  const api = solaApi(config.base, config.web, config.timeoutMs);
  const folder = join(ctx.records.storage.root, "sola");
  const credentials = solaCredentials(ctx.records.storage.root, city);
  ctx.svc.provide(city, solaProvider({ config, api, credentials, is: (asker, who) => isWho(ctx, city, asker, who) }));
  if (!config.auto) return;
  const logger = ctx.logger("sola");
  const job = intake({
    city,
    web: config.web,
    reader: api,
    reviewers: () => {
      const state = ctx.cities.state(city);
      return new Set([...state.roles].filter(([, roles]) => roles.has("coordinator") || roles.has("curator")).map(([who]) => who));
    },
    reviewerAt: (did, at) => {
      const terms = ctx.cities.terms(city);
      return heldAt(terms, did, "coordinator", at) || heldAt(terms, did, "curator", at);
    },
    records: (type) => currentRecords(ctx.records.storage, city, type),
    sign: (type, key, body) => ctx.cities.put(type, key, body),
    store: fileIntakeStore(folder, city),
    broken: () => credentials.read()?.broken ?? false,
    kept: (id) => (ctx.records.storage.existing(city)?.atPath("v02/record", id).length ?? 0) > 0,
    maxNew: config.maxNew,
    pullMs: config.pullMs,
    log: (message) => logger.warn(message),
  });
  ctx.effect(() => job.start(), "sola intake");
  // A grant or a follow kept: a round soon, as V0.2 ran one when a grant came.
  ctx.on("records/kept", (header) => {
    if (header.to === city && header.by !== city && (header.type === "sola/auto" || header.type === "sola/follow")) job.soon();
  });
}

export { description };
