// 大使馆's model: the city this page is in, read from its chain and kept in
// memory as one source (model.ts Embassy), and the steps a coordinator, an
// inviter or a resident takes, each signed by the rules of specs/city.md.
// Whether a step may be taken is worked out here from the folded state, again
// just before signing; the host and every reader judge the record again, so
// nothing here is the last word.
//
// It reads when the app comes up, and again whenever records change here.
// Only that first reading may ask the city's host for the city's chain
// (ctx.city.refresh); a reading again reads this device alone
// (ctx.city.settled): bringing it in line with the host is the sync service's
// work. The state of the city's keyed services is asked of the host once the
// person is first read as a coordinator, and again when they set or test a
// key, never on a reading again. The rows the machine's operator hands the
// city to switch (zumind 0182) are asked of the host at that same moment and
// when a coordinator switches one; a pol/svc record the city signed since,
// held here, says the row's state from then on. When the device's service
// table gains or loses a service (as when one is switched), the services
// shown and the keys of that service are read again. A part of the snapshot that did not change
// keeps its reference, so a component that picks it is not drawn again.
//
// The compartment has no clock, no timer and no network: time is ctx.clock's,
// randomness ctx.random's, and a record written with no way to the city
// waits on the device (an invitation, a word for the card), or is refused at
// once (a governance record, which counts only once the host has put it on
// the chain).

import { type AppContext, cell, derive, type KeyedService, localReady, newKey, notYet, type PAGE_SERVICES } from "@pol/app-kit";
import { fromHex, INVITE_TYPE, ROLE_TYPE, recordCid, sha256, toHex } from "@pol/zu";
import { ASK_TYPE, changeOf } from "./card.ts";
import { cityOf, type Read } from "./city.ts";
import type { Embassy, EmbassyAppKey, EmbassyKey, EmbassyModel, EmbassySwitch } from "./model.ts";
import { type Act, admit, appoint, mayInvite, readTown, resign, type Town, vote } from "./town.ts";
import { embassyUnit } from "./units.ts";

/** The city's keyed services, by key kind: DeepSeek is ai, Soniox is stt, OpenRouter is art. */
const KINDS = { deepseek: "svc.ai", soniox: "svc.stt", openrouter: "svc.art" } as const;
export const KEYED = ["svc.ai", "svc.stt", "svc.art"] as const;
export const CITY_SERVICES = ["svc.ai", "svc.stt", "svc.art", "svc.link", "svc.shot", "svc.geo", "svc.sola"] as const;
/** The social platforms whose application credentials a coordinator sets here (zumind 0179); Bluesky needs none. */
const APPS = { x: "svc.x", ins: "svc.ins", farcaster: "svc.farcaster" } as const;
export const APP_SERVICES = ["svc.x", "svc.ins", "svc.farcaster"] as const;
/** The switches of the host's rows the operator hands the city (zumind 0182). */
export const SWITCH_SERVICE = "svc.switch";
/** What a coordinator reads when 网页截图 is turned on and the host's machine has no browser that starts. */
export const NO_BROWSER = "这台服务器上没有可用于网页截图的浏览器，需由服务器运营者安装后才能开启";
/** What a coordinator reads when another row is turned on and does not start on the host's machine. */
export const NOT_STARTED = "这项服务在这台服务器上没能启动，需由服务器运营者处理后才能开启";
type Optional = (typeof CITY_SERVICES)[number] | (typeof APP_SERVICES)[number] | typeof SWITCH_SERVICE;
type Ctx = AppContext<(typeof PAGE_SERVICES)[number] | "random" | "data", Optional>;

const WORDS: ReadonlySet<string> = new Set(["ok", "missing", "invalid", "empty", "unknown", "unreachable"]);
const isFailed = (v: unknown): v is { readonly word: string; readonly status: number | bigint; readonly at: number | bigint } =>
  typeof v === "object" &&
  v !== null &&
  typeof (v as { word?: unknown }).word === "string" &&
  (typeof (v as { status?: unknown }).status === "number" || typeof (v as { status?: unknown }).status === "bigint") &&
  (typeof (v as { at?: unknown }).at === "number" || typeof (v as { at?: unknown }).at === "bigint");

/** A service's `state` answer as the page reads it (svc-kit.ts); never the key. */
const keyOf = (got: Record<string, unknown>): EmbassyKey => ({
  state: typeof got.key === "string" && WORDS.has(got.key) ? (got.key as EmbassyKey["state"]) : "unknown",
  at: typeof got.at === "number" || typeof got.at === "bigint" ? Number(got.at) : 0,
  from: got.from === "city" || got.from === "host" ? got.from : "",
  ...(typeof got.model === "string" && got.model !== "" ? { model: got.model } : {}),
  ...(typeof got.balance === "string" && got.balance !== "" ? { balance: got.balance } : {}),
  ...(typeof got.currency === "string" && got.currency !== "" ? { currency: got.currency } : {}),
  ...(isFailed(got.failed) ? { failed: { word: got.failed.word, status: Number(got.failed.status), at: Number(got.failed.at) } } : {}),
});

/** A social service's `keys` answer as the page reads it (svc-social app-keys.ts); never a value. */
const appKeysOf = (got: {
  readonly keys: readonly { readonly name: string; readonly key: string; readonly from: string }[];
}): EmbassyAppKey[] =>
  got.keys.map((k) => ({ name: k.name, set: k.key !== "missing", from: k.from === "city" || k.from === "host" ? k.from : "" }));

/** The switch service's `list` or `set` answer as the page reads it. */
const switchesOf = (got: {
  readonly rows: readonly { readonly id: string; readonly on: boolean; readonly by?: string; readonly at?: number | bigint }[];
}): EmbassySwitch[] =>
  got.rows.map((r) => ({
    id: r.id,
    on: r.on,
    ...(r.by !== undefined ? { by: r.by } : {}),
    ...(r.at !== undefined ? { at: Number(r.at) } : {}),
  }));

/** The rows as the host last told them, each overtaken by a later choice the city signed that is held here. */
const switchesNow = (told: readonly EmbassySwitch[], held: ReadonlyMap<string, { on: boolean; by: string; at: number }>): EmbassySwitch[] =>
  told.map((row) => {
    const chose = held.get(row.id);
    return chose && chose.at > (row.at ?? 0) ? { id: row.id, on: chose.on, by: chose.by, at: chose.at } : row;
  });

/** Where an invitation's secret is kept on the device that opened it (ctx.data), by the invitation's record key. */
export const SECRET_TYPE = "embassy/invite";

/** The error for something V0.2 did that pol's records and rules do not carry: the person reads that it is not supported yet. */
export const missing = (what: string): Error => notYet(`pol has no ${what} yet`);

/** Signs what `act` works out from the chain as it is now, after its last record; signs again once when the chain moved on (specs/city.md "The Chain"). */
export async function signAct(ctx: Ctx, act: Act, localTown?: () => Promise<Town>): Promise<void> {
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
        // A governance record counts only once the host has put it on the chain: it does not wait on the device.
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
};

/** A value as text, its sets and maps as lists: two readings that say the same are the same text. */
const text = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) => (v instanceof Set ? [...v] : v instanceof Map ? [...v] : v));

/** `next`, with each part that reads the same as in `was` kept as `was` had it; `was` itself when nothing changed. */
export function kept(was: Embassy, next: Embassy): Embassy {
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
  };
  return (Object.keys(out) as (keyof Embassy)[]).every((k) => out[k] === was[k]) ? was : out;
}

export function embassyOf(ctx: Ctx): EmbassyModel {
  let read: Read | undefined;
  let lastEmbassy: Embassy = EMPTY;
  /** The city's keyed services as the host last told this coordinator. */
  const keysCell = cell<Record<string, EmbassyKey>>({});
  /** The social platforms' application credentials as the host last told this coordinator. */
  const appsCell = cell<Record<string, readonly EmbassyAppKey[]>>({});
  /** The rows the operator hands the city to switch, as the host last told this coordinator. */
  const switchCell = cell<readonly EmbassySwitch[]>([]);
  let keysAsked = false;

  const cityDid = ctx.city.now().did;
  const slice = ctx.projections.register(embassyUnit(cityDid));
  // Ask the host for the city's governance chain once on open; afterwards ctx.city.source updates from store/batch.
  void ctx.city.refresh().catch(() => undefined);

  const me = (): string => ctx.city.source.getSnapshot().me ?? "";
  // The social row (svc-social) provides the four platforms: it runs when any of them is offered here.
  const servicesNow = (): string[] => [
    ...CITY_SERVICES.filter((name) => ctx[name] !== undefined).map((name) => name.slice(4)),
    ...(APP_SERVICES.some((name) => ctx[name] !== undefined) ? ["social"] : []),
  ];
  /** The services this device has from the city now: read again when its service table changes. */
  const servicesCell = cell<readonly string[]>(servicesNow());

  const embassy = derive(
    [slice, slice.status, ctx.city.source, keysCell, appsCell, servicesCell, switchCell],
    (data, status, view, keyInfo, appInfo, present, told): Embassy => {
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
  /** Asks the host each keyed service's state. A host that cannot be asked says so. */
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
  /** Asks the host which of each social platform's application credentials are set. A platform not answered is left out. */
  const readApps = async (): Promise<void> => {
    if (!standing().coordinator) return;
    const next: Record<string, readonly EmbassyAppKey[]> = {};
    await Promise.all(
      Object.entries(APPS).map(async ([platform, service]) => {
        const bridge = ctx[service];
        if (!bridge) return;
        try {
          next[platform] = appKeysOf(await bridge.call("keys", {}));
        } catch {
          /* left out: the row shows again once the host answers */
        }
      }),
    );
    appsCell.set(next);
  };

  /** Asks the host which rows the operator hands the city to switch. A host without the switch offers none. */
  const readSwitches = async (): Promise<void> => {
    if (!standing().coordinator) return;
    const bridge = ctx[SWITCH_SERVICE];
    if (!bridge) {
      switchCell.set([]);
      return;
    }
    try {
      switchCell.set(switchesOf(await bridge.call("list", {})));
    } catch {
      /* kept as last told: the rows show again once the host answers */
    }
  };

  const maybeReadKeys = (): void => {
    if (keysAsked) return;
    if (!slice.status.getSnapshot().ready) return;
    if (!standing().coordinator) return;
    keysAsked = true;
    void readKeys().catch(() => undefined);
    void readApps().catch(() => undefined);
    void readSwitches().catch(() => undefined);
  };
  // A service came or went on this device (the city switched one, or the list was read again): what is shown of it,
  // and its keys, are read again; nothing else is.
  const keyed: ReadonlySet<string> = new Set(Object.values(KINDS).map((s) => s.slice(4)));
  const platforms: ReadonlySet<string> = new Set(Object.values(APPS).map((s) => s.slice(4)));
  const stopHearing = ctx.on?.("services/changed", (name) => {
    servicesCell.set(servicesNow());
    if (!keysAsked) return;
    if (keyed.has(name)) void readKeys().catch(() => undefined);
    if (platforms.has(name)) void readApps().catch(() => undefined);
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
  /**
   * A word for the city's card (card.ts): signed by a coordinator in office, to the city, with the fields to change.
   * It waits on the device while the city cannot be reached; the city's host signs the card with it once it comes.
   */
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
      // A secret that does not hash to what the invitation carries is not this invitation's.
      if (secret === undefined || inv.by !== me() || !/^[0-9a-f]{64}$/.test(secret)) return undefined;
      return `${inv.id}.${toHex(fromHex(secret))}`;
    },
    async revoke(inv) {
      // specs/city.md: "The signer withdraws it by removing it." A record is removed only by the one who signed it:
      // pol has no way for a coordinator to withdraw another person's invitation.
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
    // On or off the public list (zumind 0153), on the city's card.
    setOpen: (on) => changeCard({ listed: on }),
    // Closed or open again (zumind 0184), on the city's card: a closed city takes only the word that opens it.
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
        // Turned on, the row did not start on the host's machine (svc-switch `unready`): it stays off, and only the
        // machine's operator can change that. The host's own words (which file is missing) are for the operator's log.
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
