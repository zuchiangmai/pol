import {
  type AppContext,
  assignable,
  cell,
  classifyServiceFailure,
  createServiceClient,
  derive,
  GARDEN_REVOKE_TYPE,
  type KeyedService,
  localReady,
  newInviteSecret,
  newKey,
  notYet,
  type PAGE_SERVICES,
  resolveCityDid,
  resolveServiceReadiness,
  type SharedServiceClient,
  seatLinkKey,
  seatLock,
  seatPathOf,
} from "@pol/app-kit";
import {
  grantKey,
  SOCIAL_ENTITY_NAME_MAX,
  SOCIAL_ENTITY_TYPE,
  SOCIAL_GRANT_ROLES,
  SOCIAL_GRANT_TYPE,
  SOCIAL_PLATFORMS,
  type SocialEntityAccount,
  type SocialGrantRole,
  type SocialPlatform,
} from "@pol/contract/svc/social";
import {
  AI_ACCESS_STANDINGS,
  AI_CAPABILITY_PROFILE_IDS,
  AI_CAPABILITY_PROFILES,
  type AiAccessStanding,
  type AiCapabilityPolicy,
  type AiCapabilityProfileId,
  type CityRoutes,
  defaultCityRoutes,
  type ModelTarget,
} from "@pol/svc-kit/catalog";
import { fromHex, INVITE_TYPE, ROLE_TYPE, recordCid, resolveSeatDid, sha256, toHex, type ValueMap } from "@pol/zu";
import { ASK_TYPE, changeOf } from "./card.ts";
import { cityOf, type Read } from "./city.ts";
import { embassyCommands } from "./commands.ts";
import type {
  Embassy,
  EmbassyAppKey,
  EmbassyConfigState,
  EmbassyKey,
  EmbassyModel,
  EmbassyProvider,
  EmbassySocialAccount,
  EmbassySwitch,
} from "./model.ts";
import { QUOTA_SERVICE, quotaOf } from "./quota.ts";
import { type Act, admit, appoint, mayInvite, readTown, remove, resign, type Town, vote } from "./town.ts";
import { embassyUnit } from "./units.ts";

const KINDS = { deepseek: "svc.ai", soniox: "svc.stt", openrouter: "svc.art" } as const;
export const CITY_SERVICES = [
  "svc.ai",
  "svc.stt",
  "svc.zutalk",
  "svc.art",
  "svc.echo",
  "svc.link",
  "svc.shot",
  "svc.geo",
  "svc.sola",
  "svc.live",
] as const;
const APPS = { x: "svc.x", ins: "svc.ins", fb: "svc.fb", threads: "svc.threads", farcaster: "svc.farcaster" } as const;
const SOCIAL_BRIDGES = {
  x: "svc.x",
  ins: "svc.ins",
  fb: "svc.fb",
  threads: "svc.threads",
  bsky: "svc.bsky",
  farcaster: "svc.farcaster",
} as const;
export const SOCIAL_SERVICES = ["svc.x", "svc.ins", "svc.fb", "svc.threads", "svc.bsky", "svc.farcaster"] as const;
export const SWITCH_SERVICE = "svc.switch";
export const CONFIG_SERVICE = "svc.config";
const NO_BROWSER =
  "This server has no browser for web screenshots. The server’s operator needs to install one before this can be turned on.";
const NOT_STARTED = "This service couldn’t start on this server. The server’s operator needs to fix this before it can be turned on.";
const DID_REF = /^did:[a-z]+:[a-zA-Z0-9._:%-]*[a-zA-Z0-9._-]$/;
const HANDOFF_RETURN = "/.well-known/pol-social/handoff";
type CitySocial = { readonly accounts: readonly EmbassySocialAccount[]; readonly read: readonly SocialPlatform[] };
type Optional =
  | (typeof CITY_SERVICES)[number]
  | (typeof SOCIAL_SERVICES)[number]
  | typeof SWITCH_SERVICE
  | typeof CONFIG_SERVICE
  | typeof QUOTA_SERVICE
  | "domain.services";
type Ctx = AppContext<(typeof PAGE_SERVICES)[number] | "random" | "data", Optional>;

const WORDS: ReadonlySet<string> = new Set(["ok", "missing", "invalid", "empty", "unknown", "unreachable"]);
const isFailed = (v: unknown): v is { readonly word: string; readonly status: number | bigint; readonly at: number | bigint } =>
  typeof v === "object" &&
  v !== null &&
  typeof (v as { word?: unknown }).word === "string" &&
  (typeof (v as { status?: unknown }).status === "number" || typeof (v as { status?: unknown }).status === "bigint") &&
  (typeof (v as { at?: unknown }).at === "number" || typeof (v as { at?: unknown }).at === "bigint");

const keyOf = (got: Record<string, unknown>): EmbassyKey => ({
  state: typeof got.key === "string" && WORDS.has(got.key) ? (got.key as EmbassyKey["state"]) : "unknown",
  at: typeof got.at === "number" || typeof got.at === "bigint" ? Number(got.at) : 0,
  from: got.from === "city" || got.from === "host" ? got.from : "",
  ...(typeof got.model === "string" && got.model !== "" ? { model: got.model } : {}),
  ...(typeof got.balance === "string" && got.balance !== "" ? { balance: got.balance } : {}),
  ...(typeof got.currency === "string" && got.currency !== "" ? { currency: got.currency } : {}),
  ...(isFailed(got.failed) ? { failed: { word: got.failed.word, status: Number(got.failed.status), at: Number(got.failed.at) } } : {}),
});

const appKeysOf = (got: {
  readonly keys: readonly { readonly name: string; readonly key: string; readonly from: string }[];
}): EmbassyAppKey[] =>
  got.keys.map((k) => ({ name: k.name, set: k.key !== "missing", from: k.from === "city" || k.from === "host" ? k.from : "" }));

const switchesOf = (got: {
  readonly rows: readonly { readonly id: string; readonly on: boolean; readonly by?: string; readonly at?: number | bigint }[];
}): EmbassySwitch[] =>
  got.rows.map((r) => ({
    id: r.id,
    on: r.on,
    ...(r.by !== undefined ? { by: r.by } : {}),
    ...(r.at !== undefined ? { at: Number(r.at) } : {}),
  }));

const switchesNow = (told: readonly EmbassySwitch[], held: ReadonlyMap<string, { on: boolean; by: string; at: number }>): EmbassySwitch[] =>
  told.map((row) => {
    const chose = held.get(row.id);
    return chose && chose.at > (row.at ?? 0) ? { id: row.id, on: chose.on, by: chose.by, at: chose.at } : row;
  });

const asRec = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

const parseTarget = (v: unknown): ModelTarget | undefined => {
  const o = asRec(v);
  if (!o || typeof o.provider !== "string" || typeof o.model !== "string") return undefined;
  return { provider: o.provider, model: o.model, ...(o.zdr === true ? { zdr: true } : {}) };
};

const parseTargets = (v: unknown): ModelTarget[] =>
  Array.isArray(v)
    ? v.flatMap((x) => {
        const t = parseTarget(x);
        return t ? [t] : [];
      })
    : [];

function parseConfigState(raw: Record<string, unknown>): EmbassyConfigState | undefined {
  const rawProviders = Array.isArray(raw.providers) ? raw.providers : undefined;
  const rawRoutes = asRec(raw.routes);
  const rawResolved = asRec(raw.resolved);
  if (!rawProviders || !rawRoutes || !rawResolved) return undefined;
  const providers: EmbassyProvider[] = [];
  for (const item of rawProviders) {
    const o = asRec(item);
    if (!o || typeof o.id !== "string" || typeof o.label !== "string") continue;
    const rawFields = Array.isArray(o.fields) ? o.fields : [];
    const fields = rawFields.flatMap((rf) => {
      const f = asRec(rf);
      if (!f || typeof f.name !== "string" || typeof f.label !== "string") return [];
      const from: "city" | "host" | "" = f.from === "city" || f.from === "host" ? f.from : "";
      return [
        {
          name: f.name,
          label: f.label,
          envName: typeof f.envName === "string" ? f.envName : "",
          set: f.set === true,
          from,
        },
      ];
    });
    const statusRaw = typeof o.status === "string" && WORDS.has(o.status) ? (o.status as EmbassyProvider["status"]) : "unknown";
    const from: "city" | "host" | "" = o.from === "city" || o.from === "host" ? o.from : "";
    const powers = Array.isArray(o.powers) ? o.powers.filter((p): p is string => typeof p === "string") : [];
    providers.push({
      id: o.id,
      label: o.label,
      category: typeof o.category === "string" ? o.category : "ai",
      summary: typeof o.summary === "string" ? o.summary : "",
      custom: o.custom === true,
      ...(typeof o.baseUrl === "string" && o.baseUrl !== "" ? { baseUrl: o.baseUrl } : {}),
      status: statusRaw,
      from,
      at: typeof o.at === "number" || typeof o.at === "bigint" ? Number(o.at) : 0,
      ...(typeof o.balance === "string" && o.balance !== "" ? { balance: o.balance } : {}),
      ...(typeof o.currency === "string" && o.currency !== "" ? { currency: o.currency } : {}),
      fields,
      powers,
    });
  }

  const base = defaultCityRoutes();
  const aiObj = asRec(rawRoutes.ai);
  const fastTarget = parseTarget(aiObj?.fast);
  const visionTarget = parseTarget(aiObj?.vision);
  const writingTarget = parseTarget(aiObj?.writing);
  const assistantTarget = parseTarget(aiObj?.assistant);
  const curationTarget = parseTarget(aiObj?.curation);
  const operationsTarget = parseTarget(aiObj?.operations);
  const rawProfiles = asRec(rawRoutes.profiles);
  const profiles: Partial<Record<AiCapabilityProfileId, AiCapabilityPolicy>> = {};
  if (rawProfiles) {
    for (const id of AI_CAPABILITY_PROFILE_IDS) {
      const rp = asRec(rawProfiles[id]);
      if (!rp) continue;
      const spec = AI_CAPABILITY_PROFILES[id];
      const who =
        typeof rp.who === "string" && (AI_ACCESS_STANDINGS as readonly string[]).includes(rp.who)
          ? (rp.who as AiAccessStanding)
          : undefined;
      const think = typeof rp.think === "boolean" ? rp.think : undefined;
      const rawCaps = Array.isArray(rp.capabilities) ? rp.capabilities : undefined;
      const capabilities = rawCaps
        ? spec.defaultUses.maxCapabilities.filter((c) => rawCaps.some((x: unknown) => typeof x === "string" && x === c))
        : undefined;
      const rawPlugins = Array.isArray(rp.plugins) ? rp.plugins : undefined;
      const plugins = rawPlugins
        ? spec.defaultUses.maxPlugins.filter((p) => rawPlugins.some((x: unknown) => typeof x === "string" && x === p))
        : undefined;
      if (who !== undefined || think !== undefined || capabilities !== undefined || plugins !== undefined) {
        profiles[id] = {
          ...(who !== undefined ? { who } : {}),
          ...(think !== undefined ? { think } : {}),
          ...(capabilities !== undefined ? { capabilities } : {}),
          ...(plugins !== undefined ? { plugins } : {}),
        };
      }
    }
  }
  const routes: CityRoutes = {
    ai: {
      main: parseTarget(aiObj?.main) ?? base.ai.main,
      fallbacks: parseTargets(aiObj?.fallbacks),
      ...(fastTarget ? { fast: fastTarget } : {}),
      ...(visionTarget ? { vision: visionTarget } : {}),
      ...(writingTarget ? { writing: writingTarget } : {}),
      ...(assistantTarget ? { assistant: assistantTarget } : {}),
      ...(curationTarget ? { curation: curationTarget } : {}),
      ...(operationsTarget ? { operations: operationsTarget } : {}),
    },
    art: parseTarget(rawRoutes.art) ?? base.art,
    stt: parseTarget(rawRoutes.stt) ?? base.stt,
    customProviders: (Array.isArray(rawRoutes.customProviders) ? rawRoutes.customProviders : []).flatMap((rc) => {
      const c = asRec(rc);
      if (!c || typeof c.id !== "string" || typeof c.label !== "string" || typeof c.baseUrl !== "string") return [];
      const models = Array.isArray(c.models) ? c.models.filter((m): m is string => typeof m === "string") : [];
      return models.length > 0 ? [{ id: c.id, label: c.label, baseUrl: c.baseUrl, models }] : [];
    }),
    ...(Object.keys(profiles).length > 0 ? { profiles } : {}),
  };

  const aiMain = parseTargets(rawResolved.aiMain);
  return {
    providers,
    routes,
    resolved: {
      aiMain,
      aiFast: parseTargets(rawResolved.aiFast),
      aiVision: parseTargets(rawResolved.aiVision),
      aiWriting: Array.isArray(rawResolved.aiWriting) ? parseTargets(rawResolved.aiWriting) : aiMain,
      aiAssistant: Array.isArray(rawResolved.aiAssistant) ? parseTargets(rawResolved.aiAssistant) : aiMain,
      aiCuration: Array.isArray(rawResolved.aiCuration) ? parseTargets(rawResolved.aiCuration) : aiMain,
      aiOperations: Array.isArray(rawResolved.aiOperations) ? parseTargets(rawResolved.aiOperations) : aiMain,
      art: parseTargets(rawResolved.art),
      stt: parseTargets(rawResolved.stt),
    },
  };
}

export const SECRET_TYPE = "embassy/invite";
const SECRET_HEX = /^(?:[0-9a-f]{32}|[0-9a-f]{64})$/;
export const SEAT_SITE_TYPES = ["site/card", "site/page", "site/index"] as const;

const missing = (what: string): Error => notYet(`pol has no ${what} yet`);

async function signAct(ctx: Ctx, act: Act, localTown?: () => Promise<Town>): Promise<void> {
  const { did, me } = ctx.city.now();
  for (let attempt = 0; ; attempt++) {
    if (attempt > 0) await ctx.city.refresh().catch(() => undefined);
    const town = attempt === 0 && localTown ? await localTown() : await readTown(ctx.store, did);
    const now = ctx.clock.now();
    const signing = me === undefined ? undefined : act(town, me, now);
    if (!signing) throw new Error("The city’s records changed, so this couldn’t be done.");
    const { who, kind, ok } = signing.body;
    const last = town.chain.at(-1)?.cid;
    try {
      await ctx.store.write({
        type: ROLE_TYPE,
        key: newKey(now, `${kind}${ok}${who}`),
        to: did,
        body: { who, kind, ok },
        prev: [...(last ? [last] : []), ...signing.acts],
        confirmed: true,
      });
      return;
    } catch (err) {
      if (attempt > 0 || classifyServiceFailure(err, { dispatched: true }).word !== "stale") throw err;
    }
  }
}

const EMPTY: Embassy = {
  me: "",
  settled: false,
  city: null,
  runs: false,
  resident: false,
  log: [],
  keys: {},
  apps: {},
  services: [],
  switches: [],
  socialAccounts: [],
  socialRead: [],
  socialGrants: [],
  socialEntities: [],
};

const text = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) => (v instanceof Set ? [...v] : v instanceof Map ? [...v] : v));

function kept(was: Embassy, next: Embassy): Embassy {
  const keep = <T>(a: T, b: T): T => (a === b || text(a) === text(b) ? a : b);
  const out: Embassy = {
    me: next.me,
    settled: next.settled,
    city: keep(was.city, next.city),
    runs: next.runs,
    resident: next.resident,
    log: keep(was.log, next.log),
    keys: keep(was.keys, next.keys),
    ...(next.apps !== undefined ? { apps: keep(was.apps ?? {}, next.apps) } : {}),
    ...(next.services !== undefined ? { services: keep(was.services ?? [], next.services) } : {}),
    ...(next.switches !== undefined ? { switches: keep(was.switches ?? [], next.switches) } : {}),
    ...(next.socialAccounts !== undefined ? { socialAccounts: keep(was.socialAccounts ?? [], next.socialAccounts) } : {}),
    ...(next.socialRead !== undefined ? { socialRead: keep(was.socialRead ?? [], next.socialRead) } : {}),
    ...(next.socialGrants !== undefined ? { socialGrants: keep(was.socialGrants ?? [], next.socialGrants) } : {}),
    ...(next.socialEntities !== undefined ? { socialEntities: keep(was.socialEntities ?? [], next.socialEntities) } : {}),
    ...(next.config !== undefined ? { config: was.config ? keep(was.config, next.config) : next.config } : {}),
    ...(next.visitors !== undefined ? { visitors: keep(was.visitors ?? [], next.visitors) } : {}),
    ...(next.handles !== undefined ? { handles: keep(was.handles ?? {}, next.handles) } : {}),
  };
  return (Object.keys(out) as (keyof Embassy)[]).every((k) => out[k] === was[k]) ? was : out;
}

export function embassyOf(ctx: Ctx): EmbassyModel {
  let read: Read | undefined;
  let lastEmbassy: Embassy = EMPTY;
  const keysCell = cell<Record<string, EmbassyKey>>({});
  const appsCell = cell<Record<string, readonly EmbassyAppKey[]>>({});
  const switchCell = cell<readonly EmbassySwitch[]>([]);
  const socialAccountsCell = cell<CitySocial>({ accounts: [], read: [] });
  const configCell = cell<EmbassyConfigState | undefined>(undefined);
  let keysAsked = false;

  const cityDid = ctx.city.now().did;
  const slice = ctx.projections.register(embassyUnit(cityDid));
  void ctx.city.refresh().catch(() => undefined);

  const typedCityClients = {
    "svc.ai": createServiceClient(ctx, "svc.ai"),
    "svc.stt": createServiceClient(ctx, "svc.stt"),
    "svc.art": createServiceClient(ctx, "svc.art"),
    "svc.echo": createServiceClient(ctx, "svc.echo"),
    "svc.link": createServiceClient(ctx, "svc.link"),
    "svc.shot": createServiceClient(ctx, "svc.shot"),
    "svc.geo": createServiceClient(ctx, "svc.geo"),
    "svc.sola": createServiceClient(ctx, "svc.sola"),
    "svc.live": createServiceClient(ctx, "svc.live"),
  } as const;
  const socialClients: { readonly [P in SocialPlatform]: SharedServiceClient<`svc.${P}`> } = {
    x: createServiceClient(ctx, "svc.x"),
    ins: createServiceClient(ctx, "svc.ins"),
    fb: createServiceClient(ctx, "svc.fb"),
    threads: createServiceClient(ctx, "svc.threads"),
    bsky: createServiceClient(ctx, "svc.bsky"),
    farcaster: createServiceClient(ctx, "svc.farcaster"),
  };
  const switchClient = createServiceClient(ctx, SWITCH_SERVICE);
  const quotaClient = createServiceClient(ctx, QUOTA_SERVICE);
  const isUntypedReady = (serviceKey: "svc.zutalk" | "svc.config"): boolean => {
    const dirSource = ctx["domain.services"];
    if (dirSource !== undefined) {
      const dir = dirSource.getSnapshot();
      return (
        resolveServiceReadiness(dir, serviceKey.slice(4), dir === undefined ? { available: ctx[serviceKey] !== undefined } : undefined) ===
        "ready"
      );
    }
    return ctx[serviceKey] !== undefined;
  };
  const configBridge = () => (isUntypedReady(CONFIG_SERVICE) ? ctx[CONFIG_SERVICE] : undefined);

  const me = (): string => ctx.city.source.getSnapshot().me ?? "";
  const isCitySvcReady = (name: (typeof CITY_SERVICES)[number]): boolean =>
    name === "svc.zutalk" ? isUntypedReady("svc.zutalk") : typedCityClients[name].status().ready;
  const servicesNow = (): string[] => [
    ...CITY_SERVICES.filter(isCitySvcReady).map((name) => name.slice(4)),
    ...(SOCIAL_PLATFORMS.some((platform) => socialClients[platform].status().ready) ? ["social"] : []),
  ];
  const servicesCell = cell<readonly string[]>(servicesNow());

  const embassy = derive(
    [slice, slice.status, ctx.city.source, keysCell, appsCell, servicesCell, switchCell, socialAccountsCell, configCell],
    (data, status, view, keyInfo, appInfo, present, told, citySocial, cfg): Embassy => {
      if (!status.ready) return lastEmbassy;
      read =
        view.did === ""
          ? undefined
          : cityOf(data.town, data.invites, view.label, ctx.clock.now(), data.card, data.keyChanges, data.elsewhere, data.seats);
      const who = view.me ?? "";
      const city = read?.city;
      const resident = city !== undefined && who !== "" && city.members.has(who);
      const coordinator = city !== undefined && who !== "" && city.coords.has(who);
      const inviter = city !== undefined && who !== "" && city.inviters.has(who);
      const runs = coordinator || (inviter && resident);
      const next: Embassy = {
        me: who,
        settled: true,
        city: city ?? null,
        runs,
        resident,
        log: read?.log ?? [],
        keys: coordinator ? keyInfo : {},
        apps: coordinator ? appInfo : {},
        services: coordinator ? present : [],
        switches: coordinator ? switchesNow(told, data.switches) : [],
        socialAccounts: coordinator ? citySocial.accounts : [],
        socialRead: coordinator ? citySocial.read : [],
        socialGrants: coordinator ? data.socialGrants : [],
        socialEntities: coordinator ? data.socialEntities : [],
        ...(coordinator && cfg ? { config: cfg } : {}),
        visitors: coordinator ? data.visitors : [],
        handles: Object.fromEntries(data.handles),
      };
      lastEmbassy = kept(lastEmbassy, next);
      return lastEmbassy;
    },
  );

  const standing = () => {
    embassy.getSnapshot();
    const who = me();
    const city = read?.city;
    if (!city || who === "") return { resident: false, coordinator: false, inviter: false };
    return { resident: city.members.has(who), coordinator: city.coords.has(who), inviter: city.inviters.has(who) };
  };
  const inviteKeyOf = (id: string): string | undefined => slice.getSnapshot().keys.get(id);
  const resolveDid = (did: string): string => {
    const fromTown = slice.status.getSnapshot().ready ? resolveSeatDid(slice.getSnapshot().town.state, did) : did;
    return fromTown !== did ? fromTown : resolveCityDid(ctx.city.source.getSnapshot(), did);
  };
  const quota = quotaOf(
    {
      get [QUOTA_SERVICE]() {
        return quotaClient.bridge();
      },
      store: ctx.store,
      clock: ctx.clock,
    },
    () => ctx.city.source.getSnapshot().did,
    me,
    () => standing().coordinator,
    resolveDid,
  );

  const bridgeOf = (kind: string): KeyedService => {
    const service = KINDS[kind as keyof typeof KINDS];
    const bridge: KeyedService | undefined = service ? typedCityClients[service].bridge() : undefined;
    if (!bridge) throw new Error("This server doesn’t offer this service.");
    return bridge;
  };
  const readKeys = async (): Promise<void> => {
    if (!standing().coordinator) return;
    const prev = keysCell.getSnapshot();
    const next: Record<string, EmbassyKey> = {};
    await Promise.all(
      Object.entries(KINDS).map(async ([kind, service]) => {
        const bridge: KeyedService | undefined = typedCityClients[service].bridge();
        if (!bridge) return;
        try {
          const fresh = keyOf(await bridge.call("state", {}));
          const cur = prev[kind];
          if (cur && fresh.state === "unknown" && cur.state !== "unknown" && cur.at >= fresh.at) {
            const model = fresh.model ?? cur.model;
            next[kind] = { ...cur, ...(model !== undefined ? { model } : {}) };
          } else {
            next[kind] = fresh;
          }
        } catch {
          next[kind] = { state: "unreachable", at: 0, from: prev[kind]?.from ?? "" };
        }
      }),
    );
    keysCell.set(next);
  };
  const readApps = async (): Promise<void> => {
    if (!standing().coordinator) return;
    const next: Record<string, readonly EmbassyAppKey[]> = {};
    await Promise.all(
      (Object.keys(APPS) as (keyof typeof APPS)[]).map(async (platform) => {
        const bridge = socialClients[platform].bridge();
        if (!bridge) return;
        try {
          next[platform] = appKeysOf(await bridge.call("keys", {}));
        } catch {}
      }),
    );
    appsCell.set(next);
  };

  const readSwitches = async (): Promise<void> => {
    if (!standing().coordinator) return;
    const bridge = switchClient.bridge();
    if (!bridge) {
      switchCell.set([]);
      return;
    }
    try {
      switchCell.set(switchesOf(await bridge.call("list", {})));
    } catch {}
  };

  const readSocialAccounts = async (): Promise<void> => {
    if (!standing().coordinator) return;
    const read = new Set<SocialPlatform>();
    const fresh: EmbassySocialAccount[] = [];
    await Promise.all(
      SOCIAL_PLATFORMS.map(async (platform) => {
        const bridge = socialClients[platform].bridge();
        if (!bridge) return;
        try {
          const got = await bridge.call("state", {});
          if (!Array.isArray(got.accounts)) return;
          for (const a of got.accounts) {
            if (a.owner !== "city") continue;
            fresh.push({
              platform,
              id: a.id,
              handle: a.handle,
              name: a.name,
              ...(a.avatar ? { avatar: a.avatar } : {}),
              broken: Boolean(a.broken),
            });
          }
          read.add(platform);
        } catch {}
      }),
    );
    const was = socialAccountsCell.getSnapshot();
    const out = [...fresh, ...was.accounts.filter((a) => !read.has(a.platform))];
    out.sort(
      (a, b) =>
        SOCIAL_PLATFORMS.indexOf(a.platform) - SOCIAL_PLATFORMS.indexOf(b.platform) ||
        a.handle.localeCompare(b.handle) ||
        a.id.localeCompare(b.id),
    );
    socialAccountsCell.set({ accounts: out, read: SOCIAL_PLATFORMS.filter((p) => read.has(p) || was.read.includes(p)) });
  };

  const syncKeysFromConfig = (cfg: EmbassyConfigState | undefined, force: boolean): void => {
    if (!cfg) return;
    const prev = keysCell.getSnapshot();
    let changed = false;
    const next: Record<string, EmbassyKey> = { ...prev };
    for (const kind of Object.keys(KINDS)) {
      const p = cfg.providers.find((item) => item.id === kind);
      if (!p) continue;
      const cur = prev[kind];
      if (!cur && !typedCityClients[KINDS[kind as keyof typeof KINDS]].status().ready) continue;
      if (!force && cur && p.at < cur.at && p.status === "unknown") continue;
      next[kind] = {
        ...(cur?.model !== undefined ? { model: cur.model } : {}),
        state: p.status,
        at: p.at,
        from: p.from,
        ...(p.balance !== undefined ? { balance: p.balance } : {}),
        ...(p.currency !== undefined ? { currency: p.currency } : {}),
      };
      changed = true;
    }
    if (changed) keysCell.set(next);
  };

  const readConfig = async (): Promise<void> => {
    if (!standing().coordinator) return;
    const bridge = configBridge();
    if (!bridge) {
      configCell.set(undefined);
      return;
    }
    try {
      const got = await bridge.call("state", {});
      const parsed = parseConfigState(got);
      configCell.set(parsed);
      syncKeysFromConfig(parsed, false);
    } catch {}
  };

  const maybeReadKeys = (): void => {
    if (keysAsked) return;
    if (!slice.status.getSnapshot().ready) return;
    if (!standing().coordinator) return;
    keysAsked = true;
    void readKeys().catch(() => undefined);
    void readApps().catch(() => undefined);
    void readSwitches().catch(() => undefined);
    void readSocialAccounts().catch(() => undefined);
    void readConfig().catch(() => undefined);
  };
  const keyed: ReadonlySet<string> = new Set(Object.values(KINDS).map((s) => s.slice(4)));
  const platforms: ReadonlySet<string> = new Set(Object.values(APPS).map((s) => s.slice(4)));
  const socialNames: ReadonlySet<string> = new Set(Object.keys(SOCIAL_BRIDGES));
  const onServiceChanged = (name: string): void => {
    servicesCell.set(servicesNow());
    if (!keysAsked) return;
    if (keyed.has(name)) void readKeys().catch(() => undefined);
    if (platforms.has(name)) void readApps().catch(() => undefined);
    if (socialNames.has(name)) void readSocialAccounts().catch(() => undefined);
    if (name === SWITCH_SERVICE.slice(4)) void readSwitches().catch(() => undefined);
    if (name === CONFIG_SERVICE.slice(4)) void readConfig().catch(() => undefined);
    if (name === QUOTA_SERVICE.slice(4)) void quota.read().catch(() => undefined);
  };
  ctx.effect(() => {
    const stops: (() => void)[] = [];
    const stopHearing = ctx.on?.("services/changed", onServiceChanged);
    if (stopHearing) stops.push(stopHearing);
    const stopDomain = ctx["domain.services"]?.subscribe(() => {
      servicesCell.set(servicesNow());
      if (!keysAsked) return;
      void readKeys().catch(() => undefined);
      void readApps().catch(() => undefined);
      void readSocialAccounts().catch(() => undefined);
      void readSwitches().catch(() => undefined);
      void readConfig().catch(() => undefined);
      void quota.read().catch(() => undefined);
    });
    if (stopDomain) stops.push(stopDomain);
    return () => {
      for (const stop of stops) stop();
    };
  }, "embassy.services");
  const stopKeys = embassy.subscribe(maybeReadKeys);
  ctx.effect(() => stopKeys, "embassy.city");
  void localReady(slice).then(maybeReadKeys, () => undefined);

  const writeGrant = async (
    did: string,
    target: { readonly platform: SocialPlatform; readonly account: string; readonly handle?: string; readonly name?: string },
    rawMembers: readonly string[],
    rawRoles: readonly string[],
  ): Promise<void> => {
    const members: string[] = [];
    for (const raw of rawMembers) {
      const d = resolveDid(raw.trim());
      if (DID_REF.test(d) && d.length <= 256 && !members.includes(d)) members.push(d);
    }
    const roles: SocialGrantRole[] = [];
    for (const r of rawRoles) {
      if ((SOCIAL_GRANT_ROLES as readonly string[]).includes(r) && !roles.includes(r as SocialGrantRole)) roles.push(r as SocialGrantRole);
    }
    const known = socialAccountsCell.getSnapshot().accounts.find((a) => a.platform === target.platform && a.id === target.account);
    const handle = target.handle ?? known?.handle;
    const name = target.name ?? known?.name;
    await ctx.store.write({
      type: SOCIAL_GRANT_TYPE,
      key: grantKey(target.platform, did, target.account),
      to: did,
      body: {
        platform: target.platform,
        holder: did,
        account: target.account,
        ...(handle ? { handle } : {}),
        ...(name ? { name } : {}),
        shared: members.length > 0 || roles.length > 0,
        members,
        roles,
      },
    });
  };

  const load = async (): Promise<void> => {
    await localReady(slice);
    embassy.getSnapshot();
  };

  const signed = async (act: Act): Promise<void> => {
    await signAct(ctx, act, async () => (await localReady(slice)).town);
    await load();
  };
  const changeCard = async (fields: Record<string, string | boolean>): Promise<void> => {
    await load();
    if (!standing().coordinator) throw new Error("Only coordinators can change the city profile.");
    const change = changeOf(fields);
    if (!change) throw new Error("The city profile doesn’t meet the requirements. Check it and try again.");
    const now = ctx.clock.now();
    await ctx.store.write({
      type: ASK_TYPE,
      key: newKey(now, Object.keys(change).join()),
      to: ctx.city.source.getSnapshot().did,
      body: { ...change },
    });
    await load();
  };

  const keep = async (key: string, header: Parameters<typeof recordCid>[0], secret: Uint8Array): Promise<{ key: string; code: string }> => {
    const latestSlice = await localReady(slice);
    const cid = [...latestSlice.keys].find(([, k]) => k === key)?.[0] ?? recordCid(header).toString();
    await ctx.data.write(SECRET_TYPE, key, { cid, secret: toHex(secret) });
    await load();
    return { key: cid, code: `${cid}.${toHex(secret)}` };
  };

  const commands = embassyCommands({
    async readState() {
      await load();
      return {
        embassy: embassy.getSnapshot(),
        quota: quota.source.getSnapshot(),
        now: ctx.clock.now(),
      };
    },
    async aiBudgets(input) {
      await load();
      return quota.aiBudgets(input);
    },
    async previewAiBudget(input) {
      await load();
      return quota.previewAiBudget(input);
    },
    async setAiBudget(input) {
      await load();
      if (embassy.getSnapshot().city?.closed) throw new Error("This city is closed.");
      return quota.setAiBudget(input);
    },
    async readQuota() {
      await load();
      await quota.read();
    },
    async readQuotaPerson(did) {
      await load();
      await quota.readPerson(did);
      return quota.source.getSnapshot().person;
    },
    async setQuotaLimit(meter, perPerson, perCity) {
      await load();
      await quota.setLimit(meter, perPerson, perCity);
    },
    async resetQuota(did) {
      await load();
      await quota.reset(did);
    },
    async grantQuota(input) {
      await load();
      await quota.grant(input);
    },
    async revokeQuota(grant) {
      await load();
      await quota.revoke(grant);
    },
    async revokeGarden(did, reason) {
      await load();
      if (!standing().coordinator) throw new Error("Only coordinators can take down a visitor’s garden.");
      const target = did.trim();
      if (!assignable(target)) throw new Error("This is not someone's identity.");
      const fresh = (await localReady(slice)).town;
      if (fresh.state.residents.has(target)) throw new Error("Residents cannot be revoked here; remove them from the city instead.");
      const trimmed = (reason ?? "").trim().slice(0, 160);
      await ctx.store.write({
        type: GARDEN_REVOKE_TYPE,
        key: target,
        to: ctx.city.source.getSnapshot().did,
        body: trimmed === "" ? {} : { reason: trimmed },
        confirmed: true,
      });
      await load();
    },

    async invite() {
      await load();
      const { did } = ctx.city.source.getSnapshot();
      const who = me();
      const now = ctx.clock.now();
      const fresh = (await localReady(slice)).town;
      if (who === "" || !mayInvite(fresh, who)) throw new Error("Only coordinators and inviters can invite.");
      const secret = newInviteSecret((n) => ctx.random.bytes(n));
      const key = newKey(now, who);
      const header = await ctx.store.write({ type: INVITE_TYPE, key, to: did, body: { hash: sha256(secret) } });
      return keep(key, header, secret);
    },
    async codeOf(inv) {
      await load();
      const key = inviteKeyOf(inv.id);
      if (key === undefined) return undefined;
      const saved = await ctx.data.read(SECRET_TYPE);
      const kept = saved.find((item) => item.key === key)?.value;
      const secret = typeof kept?.secret === "string" ? kept.secret : undefined;
      if (secret !== undefined && inv.by === me() && SECRET_HEX.test(secret)) {
        return `${inv.id}.${toHex(fromHex(secret))}`;
      }
      if (inv.seat?.state !== "open" || inv.revoked || !standing().coordinator) return undefined;
      const linkKey = seatLinkKey(inv.id);
      const savedLink = saved.find((item) => item.key === linkKey)?.value;
      if (
        typeof savedLink?.cid === "string" &&
        savedLink.cid !== "" &&
        typeof savedLink.secret === "string" &&
        SECRET_HEX.test(savedLink.secret)
      ) {
        return `${savedLink.cid}.${toHex(fromHex(savedLink.secret))}`;
      }
      const { did } = ctx.city.source.getSnapshot();
      const fresh = newInviteSecret((n) => ctx.random.bytes(n));
      const header = await ctx.store.write({
        type: INVITE_TYPE,
        key: linkKey,
        to: did,
        body: { hash: sha256(fresh), seat: seatLock(fresh), for: inv.id, until: inv.seat.until },
        confirmed: true,
      });
      const written = await ctx.store.query({ type: INVITE_TYPE, by: header.by, to: did, key: linkKey });
      const linkCid = (written.find((r) => r.header.at === header.at)?.cid ?? recordCid(header)).toString();
      const hex = toHex(fresh);
      await ctx.data.write(SECRET_TYPE, linkKey, { cid: linkCid, secret: hex });
      await load();
      return `${linkCid}.${hex}`;
    },
    async revokeInvite(inv) {
      await load();
      if (inv.by !== me()) throw new Error("Only the person who created this invitation can revoke it.");
      const key = inviteKeyOf(inv.id);
      if (key === undefined || inv.revoked) return;
      const { did } = ctx.city.source.getSnapshot();
      if (inv.seat) {
        for (const type of SEAT_SITE_TYPES) {
          for (const r of await ctx.store.query({ type, by: inv.by, to: did })) {
            if (r.header.body !== null && seatPathOf(r.header.key)?.seat === inv.id)
              await ctx.store.remove({ type, key: r.header.key, to: did });
          }
        }
      }
      await ctx.store.remove({ type: INVITE_TYPE, key, to: did });
      await load();
    },
    admit: (who) => signed(admit(who)),

    appoint: (who, kind, on) => signed(appoint(who, kind, on)),
    async vote(who, on, why = "") {
      if (why.trim() !== "") throw missing("reason on a vote: a city/role record carries who, kind and ok only (specs/city.md)");
      await signed(vote(who, on));
    },
    remove: (who) => signed(remove(who)),
    resign: (kind) => signed(resign(kind)),

    async setSite(fields) {
      const patch: Record<string, string | boolean> = {};
      if (fields.name !== undefined) patch.name = fields.name;
      if (fields.tagline !== undefined) patch.tagline = fields.tagline;
      if (fields.about !== undefined) patch.about = fields.about;
      if (fields.logo !== undefined) patch.logo = fields.logo;
      if (fields.admit !== undefined) patch.admit = fields.admit;
      if (fields.open !== undefined) patch.listed = fields.open;
      if (fields.closed !== undefined) patch.closed = fields.closed;
      await changeCard(patch);
    },
    async setKey(kind, value) {
      await load();
      if (!standing().coordinator) throw new Error("Only coordinators can set up keys.");
      keysCell.set({ ...keysCell.getSnapshot(), [kind]: keyOf(await bridgeOf(kind).call("key", { key: value })) });
      void readConfig().catch(() => undefined);
    },
    async setAppKeys(platform, values) {
      await load();
      if (!standing().coordinator) throw new Error("Only coordinators can set up keys.");
      const bridge = platform in APPS ? socialClients[platform as keyof typeof APPS].bridge() : undefined;
      if (!bridge) throw new Error("This server doesn’t offer this service.");
      for (const [name, key] of Object.entries(values)) {
        const got = await bridge.call("key", { name, key });
        appsCell.set({ ...appsCell.getSnapshot(), [platform]: appKeysOf(got) });
      }
      void readConfig().catch(() => undefined);
    },
    async setProviderCredentials(provider, values) {
      await load();
      if (!standing().coordinator) throw new Error("Only coordinators can set up keys.");
      const bridge = configBridge();
      if (bridge) {
        const got = await bridge.call("set-key", { provider, values: { ...values } });
        const parsed = parseConfigState(got);
        configCell.set(parsed);
        syncKeysFromConfig(parsed, true);
        void Promise.all([readKeys(), readApps()]).catch(() => undefined);
        return;
      }
      if (provider in KINDS) {
        keysCell.set({ ...keysCell.getSnapshot(), [provider]: keyOf(await bridgeOf(provider).call("key", { key: values.key ?? "" })) });
        return;
      }
      const platform = provider === "neynar" ? "farcaster" : provider;
      const appBridge = platform in APPS ? socialClients[platform as keyof typeof APPS].bridge() : undefined;
      if (!appBridge) throw new Error("This host does not run the unified configuration service yet");
      const mapped = provider === "neynar" ? { apiKey: values.key ?? "" } : values;
      for (const [name, key] of Object.entries(mapped)) {
        const got = await appBridge.call("key", { name, key });
        appsCell.set({ ...appsCell.getSnapshot(), [platform]: appKeysOf(got) });
      }
    },
    async probeProvider(provider) {
      await load();
      if (!standing().coordinator) return;
      const bridge = configBridge();
      if (bridge) {
        const got = await bridge.call("state", { check: true, provider });
        const parsed = parseConfigState(got);
        configCell.set(parsed);
        syncKeysFromConfig(parsed, true);
        return;
      }
      if (provider in KINDS) {
        const b = bridgeOf(provider);
        const prev = keysCell.getSnapshot();
        try {
          keysCell.set({ ...prev, [provider]: keyOf(await b.call("state", { check: true })) });
        } catch {
          keysCell.set({ ...prev, [provider]: { state: "unreachable", at: 0, from: prev[provider]?.from ?? "" } });
        }
      }
    },
    async setRoutes(input) {
      await load();
      if (!standing().coordinator) throw new Error("Only coordinators can edit model routing");
      const bridge = configBridge();
      if (!bridge) throw new Error("This host does not provide the unified configuration service");
      const toMap = (t: ModelTarget): ValueMap => ({ provider: t.provider, model: t.model, ...(t.zdr ? { zdr: true } : {}) });
      const profilesMap: Record<string, ValueMap> = {};
      if (input.profiles) {
        for (const id of AI_CAPABILITY_PROFILE_IDS) {
          const entry = input.profiles[id];
          if (!entry) continue;
          profilesMap[id] = {
            ...(entry.who !== undefined ? { who: entry.who } : {}),
            ...(entry.think !== undefined ? { think: entry.think } : {}),
            ...(entry.capabilities !== undefined ? { capabilities: [...entry.capabilities] } : {}),
            ...(entry.plugins !== undefined ? { plugins: [...entry.plugins] } : {}),
          };
        }
      }
      const payload: ValueMap = {
        ...(input.aiMain ? { aiMain: toMap(input.aiMain) } : {}),
        ...(input.aiFallbacks ? { aiFallbacks: input.aiFallbacks.map(toMap) } : {}),
        ...(input.aiFast ? { aiFast: toMap(input.aiFast) } : {}),
        ...(input.clearAiFast ? { clearAiFast: true } : {}),
        ...(input.aiVision ? { aiVision: toMap(input.aiVision) } : {}),
        ...(input.clearAiVision ? { clearAiVision: true } : {}),
        ...(input.aiWriting ? { aiWriting: toMap(input.aiWriting) } : {}),
        ...(input.clearAiWriting ? { clearAiWriting: true } : {}),
        ...(input.aiAssistant ? { aiAssistant: toMap(input.aiAssistant) } : {}),
        ...(input.clearAiAssistant ? { clearAiAssistant: true } : {}),
        ...(input.aiCuration ? { aiCuration: toMap(input.aiCuration) } : {}),
        ...(input.clearAiCuration ? { clearAiCuration: true } : {}),
        ...(input.aiOperations ? { aiOperations: toMap(input.aiOperations) } : {}),
        ...(input.clearAiOperations ? { clearAiOperations: true } : {}),
        ...(input.art ? { art: toMap(input.art) } : {}),
        ...(input.stt ? { stt: toMap(input.stt) } : {}),
        ...(Object.keys(profilesMap).length > 0 ? { profiles: profilesMap } : {}),
      };
      const got = await bridge.call("set-routes", payload);
      configCell.set(parseConfigState(got));
    },
    async saveCustomProvider(input) {
      await load();
      if (!standing().coordinator) throw new Error("Only coordinators can configure custom endpoints");
      const bridge = configBridge();
      if (!bridge) throw new Error("This host does not provide the unified configuration service");
      const got = await bridge.call("save-custom", {
        id: input.id,
        label: input.label,
        baseUrl: input.baseUrl,
        models: [...input.models],
        ...(input.key !== undefined ? { key: input.key } : {}),
      });
      configCell.set(parseConfigState(got));
    },
    async removeCustomProvider(id) {
      await load();
      if (!standing().coordinator) throw new Error("Only coordinators can remove custom endpoints");
      const bridge = configBridge();
      if (!bridge) throw new Error("This host does not provide the unified configuration service");
      const got = await bridge.call("remove-custom", { id });
      configCell.set(parseConfigState(got));
    },
    async setService(id, on) {
      await load();
      if (!standing().coordinator) throw new Error("Only coordinators can turn this city’s services on or off.");
      const bridge = switchClient.bridge();
      if (!bridge) throw new Error("This server doesn’t offer this service.");
      const got = await bridge.call("set", { id, on }).catch((err: unknown): never => {
        if (classifyServiceFailure(err, { dispatched: true }).word !== "unready") throw err;
        throw Object.assign(new Error(id === "shot" ? NO_BROWSER : NOT_STARTED), { word: "unready" });
      });
      switchCell.set(switchesOf(got));
    },
    async probeKey(kind) {
      await load();
      if (!standing().coordinator) return;
      const bridge = bridgeOf(kind);
      const prev = keysCell.getSnapshot();
      let next: EmbassyKey;
      try {
        next = keyOf(await bridge.call("state", { check: true }));
      } catch {
        next = { state: "unreachable", at: 0, from: prev[kind]?.from ?? "" };
      }
      keysCell.set({ ...prev, [kind]: next });
    },
    async refreshSocialAccounts() {
      await load();
      await readSocialAccounts();
    },
    async startSocialAuth(platform, returnTo) {
      await load();
      if (!standing().coordinator) throw new Error("Only coordinators can manage city social accounts.");
      const bridge = socialClients[platform].bridge();
      if (!bridge) throw new Error("This server doesn’t offer this service.");
      const got = await bridge.call("auth", { owner: "city", returnTo });
      return {
        kind: got.kind,
        ...(got.url ? { url: got.url } : {}),
        ...(got.state ? { state: got.state } : {}),
        ...(got.publicKey ? { publicKey: got.publicKey } : {}),
      };
    },
    async createSocialConnectLink(platform, origin) {
      await load();
      if (!standing().coordinator) throw new Error("Only coordinators can manage city social accounts.");
      const bridge = socialClients[platform].bridge();
      if (!bridge) throw new Error("This server doesn’t offer this service.");
      const got = await bridge.call("auth", { owner: "city", returnTo: HANDOFF_RETURN });
      if (!got.state) throw new Error("Set this platform’s application credentials under API Keys first.");
      return {
        state: got.state,
        url: `${origin.replace(/\/+$/, "")}/.well-known/pol-social/connect/${platform}/${encodeURIComponent(got.state)}`,
      };
    },
    async connectSocialAccount(platform, input) {
      await load();
      if (!standing().coordinator) throw new Error("Only coordinators can manage city social accounts.");
      const bridge = socialClients[platform].bridge();
      if (!bridge) throw new Error("This server doesn’t offer this service.");
      await bridge.call("login", {
        kind: platform === "farcaster" ? "signer" : "password",
        owner: "city",
        ...(input.handle ? { handle: input.handle.trim().replace(/^@/, "") } : {}),
        secret: input.secret.trim(),
        ...(input.pds ? { pds: input.pds.trim() } : {}),
        ...(input.fid ? { fid: input.fid.trim() } : {}),
        ...(input.apiKey ? { apiKey: input.apiKey.trim() } : {}),
      });
      await readSocialAccounts();
    },
    async disconnectSocialAccount(platform, account) {
      await load();
      if (!standing().coordinator) throw new Error("Only coordinators can manage city social accounts.");
      const bridge = socialClients[platform].bridge();
      if (!bridge) throw new Error("This server doesn’t offer this service.");
      await bridge.call("logout", { owner: "city", account });
      const { did } = ctx.city.source.getSnapshot();
      const hasGrant = (await localReady(slice)).socialGrants.some((g) => g.platform === platform && g.account === account);
      if (did && hasGrant) {
        await ctx.store.write({
          type: SOCIAL_GRANT_TYPE,
          key: grantKey(platform, did, account),
          to: did,
          body: { platform, holder: did, account, shared: false, members: [], roles: [] },
        });
      }
      await Promise.all([readSocialAccounts(), load()]);
    },
    async setSocialGrant(input) {
      await load();
      if (!standing().coordinator) throw new Error("Only coordinators can manage city social accounts.");
      const { did } = ctx.city.source.getSnapshot();
      if (!did) throw new Error("No city selected.");
      await writeGrant(did, input, input.members, input.roles);
      await load();
    },
    async saveSocialEntity(input) {
      await load();
      if (!standing().coordinator) throw new Error("Only coordinators can manage city social accounts.");
      const { did } = ctx.city.source.getSnapshot();
      if (!did) throw new Error("No city selected.");
      const name = input.name.trim();
      if (!name) throw new Error("Enter the entity's name");
      if ([...name].length > SOCIAL_ENTITY_NAME_MAX) throw new Error("The entity's name is too long");
      const accounts: SocialEntityAccount[] = [];
      for (const a of input.accounts) {
        if (!(SOCIAL_PLATFORMS as readonly string[]).includes(a.platform) || !a.account.trim()) continue;
        if (accounts.some((x) => x.platform === a.platform)) throw new Error("An entity binds one account per platform");
        accounts.push({ platform: a.platform, account: a.account.trim() });
      }
      const fold = await localReady(slice);
      const was = input.key ? fold.socialEntities.find((e) => e.key === input.key) : undefined;
      if (input.key && !was) throw new Error("This entity no longer exists");
      const now = ctx.clock.now();
      const key = was?.key ?? newKey(now, `${name}${accounts.map((a) => a.account).join()}`);
      for (const other of fold.socialEntities) {
        if (other.key === key) continue;
        if (accounts.some((a) => other.accounts.some((o) => o.platform === a.platform && o.account === a.account))) {
          throw new Error("This account already belongs to another entity");
        }
      }
      await ctx.store.write({
        type: SOCIAL_ENTITY_TYPE,
        key,
        to: did,
        body: { name, since: was?.since ?? now, accounts: accounts.map((a) => ({ platform: a.platform, account: a.account })) },
      });
      await load();
      return key;
    },
    async removeSocialEntity(key) {
      await load();
      if (!standing().coordinator) throw new Error("Only coordinators can manage city social accounts.");
      const { did } = ctx.city.source.getSnapshot();
      if (!did) throw new Error("No city selected.");
      const was = (await localReady(slice)).socialEntities.find((e) => e.key === key);
      if (!was) return;
      await ctx.store.write({
        type: SOCIAL_ENTITY_TYPE,
        key,
        to: did,
        body: { name: was.name, since: was.since, accounts: [], removed: true },
      });
      await load();
    },
  });

  return {
    sources: { embassy, quota: quota.source },
    commands,
  };
}
