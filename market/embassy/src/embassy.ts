import { type AppContext, cell, derive, type KeyedService, localReady, newKey, notYet, type PAGE_SERVICES } from "@pol/app-kit";
import { grantKey, SOCIAL_GRANT_ROLES, SOCIAL_GRANT_TYPE, SOCIAL_PLATFORMS, type SocialGrantRole } from "@pol/contract/svc/social";
import { fromHex, INVITE_TYPE, ROLE_TYPE, recordCid, sha256, toHex } from "@pol/zu";
import { ASK_TYPE, changeOf } from "./card.ts";
import { cityOf, type Read } from "./city.ts";
import type { Embassy, EmbassyAppKey, EmbassyKey, EmbassyModel, EmbassySocialAccount, EmbassySwitch } from "./model.ts";
import { type Act, admit, appoint, mayInvite, readTown, resign, type Town, vote } from "./town.ts";
import { embassyUnit } from "./units.ts";

const KINDS = { deepseek: "svc.ai", soniox: "svc.stt", openrouter: "svc.art" } as const;
export const CITY_SERVICES = ["svc.ai", "svc.stt", "svc.art", "svc.link", "svc.shot", "svc.geo", "svc.sola"] as const;
const APPS = { x: "svc.x", ins: "svc.ins", fb: "svc.fb", farcaster: "svc.farcaster" } as const;
export const APP_SERVICES = ["svc.x", "svc.ins", "svc.fb", "svc.farcaster"] as const;
const SOCIAL_BRIDGES = {
  x: "svc.x",
  ins: "svc.ins",
  fb: "svc.fb",
  bsky: "svc.bsky",
  farcaster: "svc.farcaster",
} as const;
export const SOCIAL_SERVICES = ["svc.x", "svc.ins", "svc.fb", "svc.bsky", "svc.farcaster"] as const;
/** The switches of the host's rows the operator hands the city (zumind 0182). */
export const SWITCH_SERVICE = "svc.switch";
const NO_BROWSER = "这台服务器上没有可用于网页截图的浏览器，需由服务器运营者安装后才能开启";
const NOT_STARTED = "这项服务在这台服务器上没能启动，需由服务器运营者处理后才能开启";
const DID_REF = /^did:[a-z]+:[a-zA-Z0-9._:%-]*[a-zA-Z0-9._-]$/;
const HANDOFF_RETURN = "/.well-known/pol-social/handoff";
type Optional = (typeof CITY_SERVICES)[number] | (typeof SOCIAL_SERVICES)[number] | typeof SWITCH_SERVICE;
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

/** Where an invitation's secret is kept on the device that opened it (ctx.data), by the invitation's record key. */
export const SECRET_TYPE = "embassy/invite";

const missing = (what: string): Error => notYet(`pol has no ${what} yet`);

async function signAct(ctx: Ctx, act: Act, localTown?: () => Promise<Town>): Promise<void> {
  const { did, me } = ctx.city.now();
  for (let attempt = 0; ; attempt++) {
    if (attempt > 0) await ctx.city.refresh({ force: true }).catch(() => undefined);
    const town = attempt === 0 && localTown ? await localTown() : await readTown(ctx.store, did);
    const now = ctx.clock.now();
    const signing = me === undefined ? undefined : act(town, me, now);
    if (!signing) throw new Error("城的记录已变更，无法完成此操作");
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
      if (attempt > 0 || !(err instanceof Error && "word" in err && err.word === "stale")) throw err;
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
  socialGrants: [],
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
    ...(next.socialGrants !== undefined ? { socialGrants: keep(was.socialGrants ?? [], next.socialGrants) } : {}),
  };
  return (Object.keys(out) as (keyof Embassy)[]).every((k) => out[k] === was[k]) ? was : out;
}

export function embassyOf(ctx: Ctx): EmbassyModel {
  let read: Read | undefined;
  let lastEmbassy: Embassy = EMPTY;
  const keysCell = cell<Record<string, EmbassyKey>>({});
  const appsCell = cell<Record<string, readonly EmbassyAppKey[]>>({});
  const switchCell = cell<readonly EmbassySwitch[]>([]);
  const socialAccountsCell = cell<readonly EmbassySocialAccount[]>([]);
  let keysAsked = false;

  const cityDid = ctx.city.now().did;
  const slice = ctx.projections.register(embassyUnit(cityDid));
  void ctx.city.refresh().catch(() => undefined);

  const me = (): string => ctx.city.source.getSnapshot().me ?? "";
  const servicesNow = (): string[] => [
    ...CITY_SERVICES.filter((name) => ctx[name] !== undefined).map((name) => name.slice(4)),
    ...(SOCIAL_SERVICES.some((name) => ctx[name] !== undefined) ? ["social"] : []),
  ];
  const servicesCell = cell<readonly string[]>(servicesNow());

  const embassy = derive(
    [slice, slice.status, ctx.city.source, keysCell, appsCell, servicesCell, switchCell, socialAccountsCell],
    (data, status, view, keyInfo, appInfo, present, told, citySocial): Embassy => {
      if (!status.ready) return lastEmbassy;
      read =
        view.did === ""
          ? undefined
          : cityOf(data.town, data.invites, view.label, ctx.clock.now(), data.card, data.keyChanges, data.elsewhere);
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
        socialAccounts: coordinator ? citySocial : [],
        socialGrants: coordinator ? data.socialGrants : [],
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

  const bridgeOf = (kind: string): KeyedService => {
    const service = KINDS[kind as keyof typeof KINDS];
    const bridge: KeyedService | undefined = service ? ctx[service] : undefined;
    if (!bridge) throw new Error("此主机未提供该服务");
    return bridge;
  };
  const readKeys = async (): Promise<void> => {
    if (!standing().coordinator) return;
    const prev = keysCell.getSnapshot();
    const next: Record<string, EmbassyKey> = {};
    await Promise.all(
      Object.entries(KINDS).map(async ([kind, service]) => {
        const bridge: KeyedService | undefined = ctx[service];
        if (!bridge) return;
        try {
          next[kind] = keyOf(await bridge.call("state", {}));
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
      Object.entries(APPS).map(async ([platform, service]) => {
        const bridge = ctx[service];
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
    const bridge = ctx[SWITCH_SERVICE];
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
    const out: EmbassySocialAccount[] = [];
    await Promise.all(
      SOCIAL_PLATFORMS.map(async (platform) => {
        const bridge = ctx[SOCIAL_BRIDGES[platform]];
        if (!bridge) return;
        try {
          const got = await bridge.call("state", {});
          if (!Array.isArray(got.accounts)) return;
          for (const a of got.accounts) {
            if (a.owner !== "city") continue;
            out.push({
              platform,
              id: a.id,
              handle: a.handle,
              name: a.name,
              ...(a.avatar ? { avatar: a.avatar } : {}),
              broken: Boolean(a.broken),
            });
          }
        } catch {}
      }),
    );
    out.sort(
      (a, b) =>
        SOCIAL_PLATFORMS.indexOf(a.platform) - SOCIAL_PLATFORMS.indexOf(b.platform) ||
        a.handle.localeCompare(b.handle) ||
        a.id.localeCompare(b.id),
    );
    socialAccountsCell.set(out);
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
  };
  const keyed: ReadonlySet<string> = new Set(Object.values(KINDS).map((s) => s.slice(4)));
  const platforms: ReadonlySet<string> = new Set(Object.values(APPS).map((s) => s.slice(4)));
  const socialNames: ReadonlySet<string> = new Set(Object.keys(SOCIAL_BRIDGES));
  const stopHearing = ctx.on?.("services/changed", (name) => {
    servicesCell.set(servicesNow());
    if (!keysAsked) return;
    if (keyed.has(name)) void readKeys().catch(() => undefined);
    if (platforms.has(name)) void readApps().catch(() => undefined);
    if (socialNames.has(name)) void readSocialAccounts().catch(() => undefined);
    if (name === SWITCH_SERVICE.slice(4)) void readSwitches().catch(() => undefined);
  });
  if (stopHearing) ctx.effect(() => stopHearing, "embassy.services");
  const stopKeys = embassy.subscribe(maybeReadKeys);
  ctx.effect(() => stopKeys, "embassy.city");
  void localReady(slice).then(maybeReadKeys, () => undefined);

  const load = async (): Promise<void> => {
    await localReady(slice);
    embassy.getSnapshot();
  };

  const signed = async (act: Act): Promise<void> => {
    await signAct(ctx, act, async () => (await localReady(slice)).town);
    await load();
  };
  const changeCard = async (fields: Record<string, string | boolean>): Promise<void> => {
    if (!standing().coordinator) throw new Error("仅协调者可修改城的资料");
    const change = changeOf(fields);
    if (!change) throw new Error("城的资料不符合要求");
    const now = ctx.clock.now();
    await ctx.store.write({
      type: ASK_TYPE,
      key: newKey(now, Object.keys(change).join()),
      to: ctx.city.source.getSnapshot().did,
      body: { ...change },
    });
    await load();
  };

  return {
    sources: { embassy },

    async invite() {
      const { did } = ctx.city.source.getSnapshot();
      const who = me();
      const now = ctx.clock.now();
      const fresh = (await localReady(slice)).town;
      if (who === "" || !mayInvite(fresh, who)) throw new Error("仅协调者和邀请人可邀请");
      const secret = ctx.random.bytes(32);
      const key = newKey(now, who);
      const header = await ctx.store.write({ type: INVITE_TYPE, key, to: did, body: { hash: sha256(secret) } });
      const latestSlice = await localReady(slice);
      const cid = [...latestSlice.keys].find(([, k]) => k === key)?.[0] ?? recordCid(header).toString();
      const code = `${cid}.${toHex(secret)}`;
      await ctx.data.write(SECRET_TYPE, key, { cid, secret: toHex(secret) });
      await load();
      return { key: cid, code };
    },
    async codeOf(inv) {
      const key = inviteKeyOf(inv.id);
      if (key === undefined) return undefined;
      const kept = (await ctx.data.read(SECRET_TYPE)).find((item) => item.key === key)?.value;
      const secret = typeof kept?.secret === "string" ? kept.secret : undefined;
      if (secret === undefined || inv.by !== me() || !/^[0-9a-f]{64}$/.test(secret)) return undefined;
      return `${inv.id}.${toHex(fromHex(secret))}`;
    },
    async revoke(inv) {
      if (inv.by !== me()) throw new Error("仅开设此邀请的人可撤回");
      const key = inviteKeyOf(inv.id);
      if (key === undefined || inv.revoked) return;
      await ctx.store.remove({ type: INVITE_TYPE, key, to: ctx.city.source.getSnapshot().did });
      await load();
    },
    admit: (join) => signed(admit(join.by)),

    appoint: (who, kind, on) => signed(appoint(who, kind, on)),
    async vote(who, on, why = "") {
      if (why.trim() !== "") throw missing("reason on a vote: a city/role record carries who, kind and ok only (specs/city.md)");
      await signed(vote(who, on));
    },
    resign: (kind) => signed(resign(kind)),

    edit: (field, value) => changeCard({ [field]: value }),
    setAdmit: (mode) => changeCard({ admit: mode }),
    logo: (src) => changeCard({ logo: src }),
    setOpen: (on) => changeCard({ listed: on }),
    setClosed: (on) => changeCard({ closed: on }),
    async setKey(kind, value) {
      if (!standing().coordinator) throw new Error("仅协调者可配置密钥");
      keysCell.set({ ...keysCell.getSnapshot(), [kind]: keyOf(await bridgeOf(kind).call("key", { key: value })) });
    },
    async setAppKeys(platform, values) {
      if (!standing().coordinator) throw new Error("仅协调者可配置密钥");
      const service = APPS[platform as keyof typeof APPS];
      const bridge = service ? ctx[service] : undefined;
      if (!bridge) throw new Error("此主机未提供该服务");
      for (const [name, key] of Object.entries(values)) {
        const got = await bridge.call("key", { name, key });
        appsCell.set({ ...appsCell.getSnapshot(), [platform]: appKeysOf(got) });
      }
    },
    async setService(id, on) {
      if (!standing().coordinator) throw new Error("仅协调者可开关本城的服务");
      const bridge = ctx[SWITCH_SERVICE];
      if (!bridge) throw new Error("此主机未提供该服务");
      const got = await bridge.call("set", { id, on }).catch((err: unknown): never => {
        if (err === null || typeof err !== "object" || !("word" in err) || err.word !== "unready") throw err;
        throw Object.assign(new Error(id === "shot" ? NO_BROWSER : NOT_STARTED), { word: "unready" });
      });
      switchCell.set(switchesOf(got));
    },
    async probeKey(kind) {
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
      await readSocialAccounts();
    },
    async startSocialAuth(platform, returnTo) {
      if (!standing().coordinator) throw new Error("仅协调者可管理城邦社交账号");
      const bridge = ctx[SOCIAL_BRIDGES[platform]];
      if (!bridge) throw new Error("此主机未提供该服务");
      const got = await bridge.call("auth", { owner: "city", returnTo });
      return {
        kind: got.kind,
        ...(got.url ? { url: got.url } : {}),
        ...(got.state ? { state: got.state } : {}),
        ...(got.publicKey ? { publicKey: got.publicKey } : {}),
      };
    },
    async createSocialConnectLink(platform, origin) {
      if (!standing().coordinator) throw new Error("仅协调者可管理城邦社交账号");
      const bridge = ctx[SOCIAL_BRIDGES[platform]];
      if (!bridge) throw new Error("此主机未提供该服务");
      const got = await bridge.call("auth", { owner: "city", returnTo: HANDOFF_RETURN });
      if (!got.state) throw new Error("请先在「API 密钥」中配置该平台的应用密钥");
      return {
        state: got.state,
        url: `${origin.replace(/\/+$/, "")}/.well-known/pol-social/connect/${platform}/${encodeURIComponent(got.state)}`,
      };
    },
    async connectSocialAccount(platform, input) {
      if (!standing().coordinator) throw new Error("仅协调者可管理城邦社交账号");
      const bridge = ctx[SOCIAL_BRIDGES[platform]];
      if (!bridge) throw new Error("此主机未提供该服务");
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
      if (!standing().coordinator) throw new Error("仅协调者可管理城邦社交账号");
      const bridge = ctx[SOCIAL_BRIDGES[platform]];
      if (!bridge) throw new Error("此主机未提供该服务");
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
      if (!standing().coordinator) throw new Error("仅协调者可管理城邦社交账号");
      const { did } = ctx.city.source.getSnapshot();
      if (!did) throw new Error("未选择城邦");
      const members: string[] = [];
      for (const raw of input.members) {
        const d = raw.trim();
        if (DID_REF.test(d) && d.length <= 256 && !members.includes(d)) members.push(d);
      }
      const roles: SocialGrantRole[] = [];
      for (const r of input.roles) {
        if ((SOCIAL_GRANT_ROLES as readonly string[]).includes(r) && !roles.includes(r)) roles.push(r);
      }
      const shared = members.length > 0 || roles.length > 0;
      await ctx.store.write({
        type: SOCIAL_GRANT_TYPE,
        key: grantKey(input.platform, did, input.account),
        to: did,
        body: {
          platform: input.platform,
          holder: did,
          account: input.account,
          ...(input.handle ? { handle: input.handle } : {}),
          ...(input.name ? { name: input.name } : {}),
          shared,
          members,
          roles,
        },
      });
      await load();
    },

    decline: async () => {
      throw missing("record for declining a join (specs/city.md): a join waits until it is admitted");
    },
    seat: async () => {
      throw missing("named visa for a person not here yet: an invitation carries only the hash of its secret");
    },
    object: async () => {
      throw missing("record for objecting to a proposal");
    },
    rename: async () => {
      throw missing("record for a coordinator to name a resident");
    },
    visa: async () => {
      throw missing("visa code: residency is on the city's chain, read by anyone who holds it");
    },
    rekey: async () => {
      throw missing("record for moving a resident to a new identity");
    },
  };
}
