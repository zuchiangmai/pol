import { join } from "node:path";
import { field, fields } from "@pol/boot/config";
import { description } from "@pol/contract/svc/sola";
import type {} from "@pol/host";
import { type Provider, provider, SvcFailure, ward } from "@pol/svc-kit";
import { heldAt, type ValueMap } from "@pol/zu";
import type { Context } from "cordis";
import { buildSiweMessage, defaultWalletHandle, generateWalletKey, jwtExpMs, signSiweMessage, walletAddress } from "./siwe.ts";
import { currentRecords, fileIntakeStore, intake, type SolaReader } from "./sola-intake.ts";

export { buildSiweMessage, currentRecords, defaultWalletHandle, generateWalletKey, jwtExpMs, signSiweMessage, walletAddress };

import {
  type Account,
  asObject,
  type CredentialStore,
  type Credentials,
  fileCredentials,
  isWho,
  operatedCity,
  ProviderError,
  providerJson,
  solaCredentials,
  timedFetch,
  type Who,
  whoField,
} from "@pol/svc-kit";

export { type Account, type CredentialStore, type Credentials, fileCredentials, solaCredentials };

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

export interface SolaEvent {
  id: string;
  title: string;
  about: string;
  start: number;
  end?: number;
  tz: string;
  place: string;
  venueId?: string;
  url: string;
  image: string;
  status?: string;
}

/** Social Layer's API as the service uses it. Each call throws ProviderError when Social Layer says no. */
export interface SolaApi {
  requestCode(email: string): Promise<void>;
  verifyCode(email: string, code: string): Promise<{ token: string; account: Account }>;
  nonce?(): Promise<string>;
  verifyWallet?(message: string, signature: string): Promise<{ token: string; account: Account }>;
  ensureHandle?(token: string, handle: string, nickname: string): Promise<Account | undefined>;
  create(
    token: string,
    event: Record<string, unknown>,
    roles?: readonly Record<string, unknown>[],
  ): Promise<{ id: string; status: string }>;
  update(token: string, id: string, event: Record<string, unknown>): Promise<{ id: string; status: string }>;
  cancel(token: string, id: string): Promise<void>;
  place?(token: string, name: string): Promise<string>;
  list(query: { group: string; from?: number; to?: number }): Promise<SolaEvent[]>;
}

const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const data = (j: unknown) => asObject(j)?.data ?? j;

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
  const venueId = str(venue?.id);
  return {
    id,
    title: str(e.title).slice(0, 120),
    about: str(e.content).slice(0, 4000),
    start,
    ...(Number.isFinite(end) && end > start ? { end } : {}),
    tz: str(e.timezone) || "UTC",
    place: (str(venue?.title) || str(venue?.name) || str(place?.name) || str(e.location)).slice(0, 200),
    ...(venueId ? { venueId } : {}),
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
    async nonce() {
      const j = asObject(data(await call("GET", "/auth/nonce")));
      const nonce = str(j?.nonce);
      if (!nonce) throw new ProviderError(P, 502, "no nonce");
      return nonce;
    },
    async verifyWallet(message, signature) {
      const j = asObject(data(await call("POST", "/auth/verify_wallet", { message, signature })));
      const token = str(j?.token);
      if (!token) throw new ProviderError(P, 502, "no token");
      const user = asObject(j?.user);
      return { token, account: { id: str(user?.id), name: str(user?.name) } };
    },
    async ensureHandle(token, handle, nickname) {
      try {
        const j = asObject(data(await call("PATCH", "/users/me", { user: { name: handle, nickname } }, token)));
        const user = asObject(j?.user) ?? j;
        const id = str(user?.id);
        const name = str(user?.name);
        return id && name ? { id, name } : undefined;
      } catch (err) {
        if (err instanceof ProviderError) return undefined;
        throw err;
      }
    },
    async create(token, event, roles) {
      return written(await call("POST", "/events", { event, ...(roles && roles.length > 0 ? { event_roles: roles } : {}) }, token));
    },
    async update(token, id, event) {
      return written(await call("PATCH", `/events/${encodeURIComponent(id)}`, { event }, token));
    },
    async cancel(token, id) {
      await call("DELETE", `/events/${encodeURIComponent(id)}`, undefined, token);
    },
    async place(token, name) {
      const clean = name.trim().slice(0, 120);
      if (!clean) return "";
      try {
        const j = asObject(data(await call("POST", "/places", { place: { name: clean } }, token)));
        return str(j?.id);
      } catch (err) {
        if (err instanceof ProviderError) return "";
        throw err;
      }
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

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const CODE = /^\w{4,12}$/;
const GROUP = /^[\w.:-]{1,80}$/;
const IMAGE = /^https:\/\/datastore\.sola\.day\/[^\s\\"'<>]{1,470}$/;
const RENEW_BEFORE_MS = 5 * 86_400_000;

export interface SolaOptions {
  config: Config;
  api: SolaApi;
  credentials: CredentialStore;
  is(asker: string | undefined, who: Who): boolean;
  now?: () => number;
  generateKey?: () => string;
  cityLabel?: () => string;
}

function isTokenExpired(c: Credentials, tNow: number): boolean {
  const exp = c.exp ?? jwtExpMs(c.token);
  return exp !== undefined && exp <= tNow;
}

function needsWalletRenewal(c: Credentials, tNow: number): boolean {
  if (c.broken || !c.token) return true;
  const exp = c.exp ?? jwtExpMs(c.token);
  return exp !== undefined && exp - tNow <= RENEW_BEFORE_MS;
}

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

const placeKey = (name: string): string => name.trim().replace(/\s+/g, " ").toLowerCase();

/** An event in Social Layer's form, from a push's input. */
export function solaEvent(input: ValueMap, group: string | undefined, placeId?: string): Record<string, unknown> {
  const start = Number(input.start);
  const end = input.end === undefined ? start + 3 * 3_600_000 : Number(input.end);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end <= start)
    throw new SvcFailure("bad", "the event ends after it starts");
  const kind = typeof input.kind === "string" && KINDS.includes(input.kind) ? input.kind : "other";
  const venue = typeof input.venue === "string" && input.venue ? input.venue : "";
  const place = typeof input.place === "string" ? input.place.trim().slice(0, 120) : "";
  const about = typeof input.about === "string" ? input.about : "";
  const content = !venue && !placeId && place ? (about ? `📍 ${place}\n\n${about}` : `📍 ${place}`) : about;
  const out: Record<string, unknown> = {
    title: (typeof input.title === "string" && input.title.trim()) || "Untitled",
    content,
    start_time: iso(start),
    end_time: iso(end),
    timezone: typeof input.tz === "string" && input.tz ? input.tz : "UTC",
    kind,
    status: "published",
  };
  if (typeof input.url === "string" && /^https?:\/\//.test(input.url)) out.external_url = input.url;
  if (venue) out.venue_id = venue;
  else if (placeId) out.place_id = placeId;
  if (typeof input.image === "string" && IMAGE.test(input.image)) out.image_url = input.image;
  if (group !== undefined) Object.assign(out, { group_id: group, visibility: "normal" });
  return out;
}

/** The sola service as a provider for zu-svc. */
export function solaProvider(opts: SolaOptions): Provider & { readonly renewIfDue: () => Promise<void> } {
  const { config, api, credentials, is } = opts;
  const now = opts.now ?? Date.now;
  const makeKey = opts.generateKey ?? generateWalletKey;
  const placeIds = new Map<string, string>();
  let renewing: Promise<Credentials> | undefined;

  const signInWallet = (walletKey: string): Promise<Credentials> => {
    if (renewing) return renewing;
    const run = (async (): Promise<Credentials> => {
      if (!api.nonce || !api.verifyWallet) throw new SvcFailure("busy", "Social Layer wallet sign-in is unavailable");
      const address = walletAddress(walletKey);
      const webUrl = new URL(config.web);
      const nonce = await api.nonce();
      const at = now();
      const message = buildSiweMessage({
        domain: webUrl.host,
        origin: webUrl.origin,
        address,
        nonce,
        issuedAt: iso(at),
      });
      const signature = signSiweMessage(message, walletKey);
      const verified = await api.verifyWallet(message, signature);
      let name = verified.account.name.trim();
      if (!name) {
        const handle = defaultWalletHandle(address);
        const label = opts.cityLabel?.().trim() || "";
        const nickname = label ? `${label} · Pol` : `Pol ${address.slice(2, 8)}`;
        const named = api.ensureHandle ? await api.ensureHandle(verified.token, handle, nickname) : undefined;
        name = named?.name || handle;
      }
      const exp = jwtExpMs(verified.token);
      const next: Credentials = {
        token: verified.token,
        account: { id: verified.account.id, name, address },
        at,
        broken: false,
        walletKey,
        ...(exp !== undefined ? { exp } : {}),
      };
      credentials.write(next);
      return next;
    })().finally(() => {
      if (renewing === run) renewing = undefined;
    });
    renewing = run;
    return run;
  };

  const activeToken = async (forceRenew = false): Promise<string> => {
    const c = credentials.read();
    if (!c) throw new SvcFailure("busy", "the city is not signed in to Social Layer; a coordinator signs in");
    if (c.walletKey) {
      if (forceRenew || needsWalletRenewal(c, now())) {
        const fresh = await signInWallet(c.walletKey);
        return fresh.token;
      }
      return c.token;
    }
    if (c.broken || isTokenExpired(c, now())) {
      if (!c.broken) credentials.write({ ...c, broken: true });
      throw new SvcFailure("busy", "Social Layer refused the city's sign-in; a coordinator signs in again");
    }
    return c.token;
  };

  const withToken = async <T>(work: (token: string) => Promise<T>): Promise<T> => {
    const first = await activeToken(false);
    try {
      return await work(first);
    } catch (err) {
      if (err instanceof ProviderError && err.status === 401 && credentials.read()?.walletKey) {
        const second = await activeToken(true);
        return await work(second);
      }
      throw err;
    }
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
        if (!c) return { on: false, broken: false };
        if (c.walletKey) {
          if (!c.broken && needsWalletRenewal(c, now())) void signInWallet(c.walletKey).catch(() => undefined);
          return { on: true, broken: c.broken, account: { ...c.account } };
        }
        const dead = c.broken || isTokenExpired(c, now());
        return { on: true, broken: dead, account: { ...c.account } };
      },
      async connect() {
        const cur = credentials.read();
        const walletKey = cur?.walletKey || makeKey();
        const next = await signInWallet(walletKey);
        return { account: { ...next.account } };
      },
      async code(input) {
        if (!EMAIL.test(input.email)) throw new SvcFailure("bad", "not an email");
        await api.requestCode(input.email);
        return {};
      },
      async login(input) {
        if (!EMAIL.test(input.email)) throw new SvcFailure("bad", "not an email");
        if (!CODE.test(input.code)) throw new SvcFailure("bad", "not a code");
        const { token: t, account } = await api.verifyCode(input.email, input.code);
        const exp = jwtExpMs(t);
        credentials.write({ token: t, account, at: now(), broken: false, ...(exp !== undefined ? { exp } : {}) });
        return { account: { ...account } };
      },
      async logout() {
        credentials.write(undefined);
        return {};
      },
      async push(input) {
        const group = input.group;
        if (!GROUP.test(group)) throw new SvcFailure("bad", "not a group id");
        const id = typeof input.id === "string" && input.id !== "" ? input.id : undefined;
        const venue = typeof input.event.venue === "string" && input.event.venue ? input.event.venue : "";
        const place = typeof input.event.place === "string" ? input.event.place.trim().slice(0, 120) : "";
        const done = await withToken(async (t) => {
          let placeId = "";
          if (!venue && place && api.place) {
            const key = placeKey(place);
            placeId = placeIds.get(key) ?? "";
            if (!placeId) {
              placeId = await api.place(t, place);
              if (placeId) placeIds.set(key, placeId);
            }
          }
          const event = solaEvent(input.event, id === undefined ? group : undefined, placeId || undefined);
          const host = typeof input.event.host === "string" ? input.event.host.trim().slice(0, 120) : "";
          const roles = id === undefined && host ? [{ role: "custom_host", item_type: "User", display_name: host }] : undefined;
          return id === undefined ? await api.create(t, event, roles) : await api.update(t, id, event);
        });
        return { id: done.id, url: `${config.web.replace(/\/$/, "")}/event/detail/${done.id}`, status: done.status };
      },
      async cancel(input) {
        await withToken((t) => api.cancel(t, input.id));
        return {};
      },
      async pull(input) {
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
    {
      connect: ward(is, ["coordinator"]),
      code: ward(is, ["coordinator"]),
      login: ward(is, ["coordinator"]),
      logout: ward(is, ["coordinator"]),
      push: ward(is, ["coordinator", "curator"]),
      cancel: ward(is, ["coordinator", "curator"]),
      pull: ward(is, [config.who, "coordinator"]),
    },
  );
  return {
    ...calls,
    renewIfDue: async () => {
      const c = credentials.read();
      if (c?.walletKey && !c.broken && needsWalletRenewal(c, now())) await signInWallet(c.walletKey);
    },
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
  const prov = solaProvider({
    config,
    api,
    credentials,
    is: (asker, who) => isWho(ctx, city, asker, who),
    cityLabel: () => ctx.cities.card()?.name ?? "",
  });
  ctx.svc.provide(city, prov);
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
    coordinatorAt: (did, at) => heldAt(ctx.cities.terms(city), did, "coordinator", at),
    records: (type) => currentRecords(ctx.records.storage, city, type),
    sign: (type, key, body) => ctx.cities.put(type, key, body),
    store: fileIntakeStore(folder, city),
    broken: () => {
      const c = credentials.read();
      if (!c) return false;
      if (c.walletKey) {
        if (!c.broken) void prov.renewIfDue().catch(() => undefined);
        return c.broken;
      }
      return c.broken || isTokenExpired(c, Date.now());
    },
    kept: (id) => (ctx.records.storage.existing(city)?.atPath("v02/record", id).length ?? 0) > 0,
    maxNew: config.maxNew,
    pullMs: config.pullMs,
    log: (message) => logger.warn(message),
  });
  ctx.effect(() => job.start(), "sola intake");
  ctx.on("records/kept", (header) => {
    if (
      header.to === city &&
      header.by !== city &&
      (header.type === "sola/auto" ||
        header.type === "sola/follow" ||
        header.type === "sola/rule" ||
        header.type === "space/item" ||
        header.type === "ev/places")
    ) {
      job.soon();
    }
  });
}

export { description };
