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
// key, never on a reading again. A part of the snapshot that did not change
// keeps its reference, so a component that picks it is not drawn again.
//
// The compartment has no clock, no timer and no network: time is ctx.clock's,
// randomness ctx.random's, and a record written with no way to the city
// waits on the device (an invitation, a word for the card), or is refused at
// once (a governance record, which counts only once the host has put it on
// the chain).

import { type AppContext, cell, type KeyedService, newKey, notYet, type PAGE_SERVICES, sliceUnit } from "@pol/app-kit";
import { fromHex, INVITE_TYPE, ROLE_TYPE, sha256, toHex } from "@pol/zu";
import { ASK_TYPE, changeOf, readCard, readKeyChanges } from "./card.ts";
import { cityOf, type Read, readInvites } from "./city.ts";
import { readElsewhere } from "./elsewhere.ts";
import type { Embassy, EmbassyKey, EmbassyModel } from "./model.ts";
import { type Act, admit, appoint, mayInvite, readTown, resign, vote } from "./town.ts";

/** The city's keyed services, by key kind: DeepSeek is ai, Soniox is stt, OpenRouter is art. */
const KINDS = { deepseek: "svc.ai", soniox: "svc.stt", openrouter: "svc.art" } as const;
export const KEYED = ["svc.ai", "svc.stt", "svc.art"] as const;
export const CITY_SERVICES = ["svc.ai", "svc.stt", "svc.art", "svc.link", "svc.shot", "svc.geo", "svc.feed", "svc.sola"] as const;
type Ctx = AppContext<(typeof PAGE_SERVICES)[number] | "random" | "data", (typeof CITY_SERVICES)[number]>;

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

/** Where an invitation's secret is kept on the device that opened it (ctx.data), by the invitation's record key. */
export const SECRET_TYPE = "embassy/invite";

/** The error for something V0.2 did that pol's records and rules do not carry: the person reads that it is not supported yet. */
export const missing = (what: string): Error => notYet(`pol has no ${what} yet`);

/** Signs what `act` works out from the chain as it is now, after its last record; signs again once when the chain moved on (specs/city.md "The Chain"). */
export async function signAct(ctx: Ctx, act: Act): Promise<void> {
  const { did, me } = ctx.city.now();
  for (let attempt = 0; ; attempt++) {
    const town = await readTown(ctx.store, did);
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

const EMPTY: Embassy = { me: "", settled: false, city: null, runs: false, resident: false, log: [], keys: {}, services: [] };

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
    ...(next.services !== undefined ? { services: keep(was.services ?? [], next.services) } : {}),
  };
  return (Object.keys(out) as (keyof Embassy)[]).every((k) => out[k] === was[k]) ? was : out;
}

export function embassyOf(ctx: Ctx): EmbassyModel {
  const embassy = cell(EMPTY);
  let read: Read | undefined;
  /** The record key of each invitation, by its CID: what withdrawing it removes. */
  let keys = new Map<string, string>();
  /** The city's keyed services as the host last told this coordinator. */
  let keyInfo: Record<string, EmbassyKey> = {};
  let keysAsked = false;
  let opened = false;
  let running: Promise<void> | undefined;
  let queued: Promise<void> | undefined;

  const me = (): string => ctx.city.now().me ?? "";
  const standing = () => {
    const who = me();
    const city = read?.city;
    if (!city || who === "") return { resident: false, coordinator: false, inviter: false };
    return { resident: city.members.has(who), coordinator: city.coords.has(who), inviter: city.inviters.has(who) };
  };
  const servicesNow = (): string[] => CITY_SERVICES.filter((name) => ctx[name] !== undefined).map((name) => name.slice(4));
  /** The snapshot as read now. */
  const show = (): void => {
    const s = standing();
    const next: Embassy = {
      me: me(),
      settled: opened,
      city: read?.city ?? null,
      runs: s.coordinator || (s.inviter && s.resident),
      resident: s.resident,
      log: read?.log ?? [],
      keys: s.coordinator ? keyInfo : {},
      services: s.coordinator ? servicesNow() : [],
    };
    embassy.set(kept(embassy.getSnapshot(), next));
  };

  const bridgeOf = (kind: string): KeyedService => {
    const service = KINDS[kind as keyof typeof KINDS];
    const bridge: KeyedService | undefined = service ? ctx[service] : undefined;
    if (!bridge) throw new Error("此主机未提供该服务");
    return bridge;
  };
  /** Asks the host each keyed service's state. A host that cannot be asked says so. */
  const readKeys = async (): Promise<void> => {
    if (!standing().coordinator) return;
    const next: Record<string, EmbassyKey> = {};
    await Promise.all(
      Object.entries(KINDS).map(async ([kind, service]) => {
        const bridge: KeyedService | undefined = ctx[service];
        if (!bridge) return;
        try {
          next[kind] = keyOf(await bridge.call("state", {}));
        } catch {
          next[kind] = { state: "unreachable", at: 0, from: keyInfo[kind]?.from ?? "" };
        }
      }),
    );
    keyInfo = next;
    show();
  };

  const readOnce = async (): Promise<void> => {
    const view = opened ? await ctx.city.settled() : await ctx.city.refresh();
    if (view.did === "") {
      read = undefined;
      keys = new Map();
    } else {
      const [town, invites, card, keyChanges, elsewhere] = await Promise.all([
        readTown(ctx.store, view.did),
        readInvites(ctx.store, view.did),
        readCard(ctx.store, view.did),
        readKeyChanges(ctx.store, view.did),
        readElsewhere(ctx.store, view.did),
      ]);
      read = cityOf(town, invites, view.label, ctx.clock.now(), card, keyChanges, elsewhere);
      keys = new Map(invites.filter((v) => !v.removed).map((v) => [v.cid, v.key]));
    }
    opened = true;
    show();
    // The host's services are asked once the person is read as a coordinator, after the city is drawn.
    if (!keysAsked && standing().coordinator) {
      keysAsked = true;
      void readKeys().catch(() => undefined);
    }
  };
  const runOnce = (): Promise<void> => {
    const p = readOnce().finally(() => {
      if (running === p) running = undefined;
    });
    running = p;
    return p;
  };
  const load = (): Promise<void> => {
    if (!running) return runOnce();
    queued ??= running.then(() => {
      queued = undefined;
      return runOnce();
    });
    return queued;
  };
  const reload = (): void => void load().catch(() => undefined);
  // Records change behind the page: projection unit + city source drive reloads.
  const cityDid = ctx.city.now().did;
  const records = ctx.projections.register(
    sliceUnit("embassy.records", [
      { to: cityDid, type: "city/*", all: true },
      { to: cityDid, type: "ev/*", all: true },
      { to: cityDid, type: "app/*", all: true },
      { to: cityDid, type: "pol/*", all: true },
    ]),
  );
  const stopRecords = records.subscribe(reload);
  const stopCity = ctx.city.source.subscribe(reload);
  ctx.effect(
    () => () => {
      stopRecords();
      stopCity();
    },
    "embassy.city",
  );
  reload();

  const signed = async (act: Act): Promise<void> => {
    await signAct(ctx, act);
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
    await ctx.store.write({ type: ASK_TYPE, key: newKey(now, Object.keys(change).join()), to: ctx.city.now().did, body: { ...change } });
    await load();
  };

  return {
    sources: { embassy },

    async invite() {
      const { did } = ctx.city.now();
      const who = me();
      const now = ctx.clock.now();
      const fresh = await readTown(ctx.store, did);
      if (who === "" || !mayInvite(fresh, who)) throw new Error("仅协调者和邀请人可邀请");
      // 32 bytes from the kernel: the hash is public, so the secret must not be guessable.
      const secret = ctx.random.bytes(32);
      const key = newKey(now, who);
      await ctx.store.write({ type: INVITE_TYPE, key, to: did, body: { hash: sha256(secret) } });
      const [written] = await ctx.store.query({ to: did, type: INVITE_TYPE, by: who, key });
      if (!written) throw new Error("邀请已创建，但未能读取，请重试");
      const code = `${written.cid}.${toHex(secret)}`;
      await ctx.data.write(SECRET_TYPE, key, { cid: String(written.cid), secret: toHex(secret) });
      await load();
      return { key: String(written.cid), code };
    },
    async codeOf(inv) {
      const key = keys.get(inv.id);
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
      const key = keys.get(inv.id);
      if (key === undefined || inv.revoked) return;
      await ctx.store.remove({ type: INVITE_TYPE, key, to: ctx.city.now().did });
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
    async setKey(kind, value) {
      if (!standing().coordinator) throw new Error("仅协调者可配置密钥");
      keyInfo = { ...keyInfo, [kind]: keyOf(await bridgeOf(kind).call("key", { key: value })) };
      show();
    },
    async probeKey(kind) {
      if (!standing().coordinator) return;
      const bridge = bridgeOf(kind);
      let next: EmbassyKey;
      try {
        next = keyOf(await bridge.call("state", { check: true }));
      } catch {
        next = { state: "unreachable", at: 0, from: keyInfo[kind]?.from ?? "" };
      }
      keyInfo = { ...keyInfo, [kind]: next };
      show();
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
