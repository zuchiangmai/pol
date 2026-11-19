// What 大使馆 hands to the view that came with pol (V0.2's embassy): the
// city read from its chain and kept in memory, so the view never waits, and
// the steps a coordinator, an inviter or a resident takes, each signed by the
// rules of specs/city.md. Whether a step may be taken is worked out here from
// the folded state, again just before signing; the host and every reader
// judge the record again, so nothing here is the last word.
//
// The compartment has no clock, no timer and no network: time is ctx.clock's,
// randomness ctx.random's, and a record written with no way to the city
// waits on the device (an invitation), or is refused at once (a governance
// record, which counts only once the host has put it on the chain).

import { type AppContext, newKey, type PAGE_SERVICES } from "@pol/app-kit";
import type { EmbassyApi, EmbassyCity, EmbassyInvite, Standing } from "@pol/app-kit/views/embassy";
import { fromHex, INVITE_TYPE, ROLE_TYPE, sha256, toHex } from "@pol/zu";
import { ASK_TYPE, changeOf, readCard } from "./card.ts";
import { cityOf, type Read, readInvites } from "./city.ts";
import { type Act, admit, appoint, leave, mayInvite, readTown, resign, vote } from "./town.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number] | "random" | "data">;

/** Where an invitation's secret is kept on the device that opened it (ctx.data), by the invitation's record key. */
export const SECRET_TYPE = "embassy/invite";

/** The error for something V0.2 did that pol's records and rules do not carry. */
export const missing = (what: string): Error => new Error(`pol has no ${what} yet`);

/** Signs what `act` works out from the chain as it is now, after its last record; signs again once when the chain moved on (specs/city.md "The Chain"). */
export async function signAct(ctx: Ctx, act: Act): Promise<void> {
  const { did, me } = ctx.city.now();
  for (let attempt = 0; ; attempt++) {
    const town = await readTown(ctx.store, did);
    const now = ctx.clock.now();
    const signing = me === undefined ? undefined : act(town, me, now);
    if (!signing) throw new Error("城的记录变了，这一步现在做不了。");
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

export function embassyOf(ctx: Ctx): EmbassyApi {
  const listeners = new Set<() => void>();
  let read: Read | undefined;
  /** The record key of each invitation, by its CID: what withdrawing it removes. */
  let keys = new Map<string, string>();
  let reading = false;
  let again = false;

  const say = (): void => {
    for (const listener of [...listeners]) listener();
  };

  const load = async (): Promise<void> => {
    // One reading at a time; a change that comes meanwhile is read once more after it.
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    try {
      const view = await ctx.city.refresh();
      if (view.did === "") {
        read = undefined;
      } else {
        const [t, invites, card] = await Promise.all([
          readTown(ctx.store, view.did),
          readInvites(ctx.store, view.did),
          readCard(ctx.store, view.did),
        ]);
        read = cityOf(t, invites, view.label, ctx.clock.now(), card);
        keys = new Map(invites.filter((v) => !v.removed).map((v) => [v.cid, v.key]));
      }
    } finally {
      reading = false;
    }
    say();
    if (again) {
      again = false;
      await load();
    }
  };
  const reload = (): void => void load().catch(() => undefined);
  const stop = ctx.store.watch({}, reload);
  ctx.effect(() => stop, "embassy.city");
  reload();

  const me = (): string => ctx.city.now().me ?? "";
  const standing = (): Standing => {
    const who = me();
    const city = read?.city;
    if (!city || who === "") return { resident: false, coordinator: false, curator: false, inviter: false, invites: false };
    const coordinator = city.coords.has(who);
    const inviter = city.inviters.has(who);
    return { resident: city.members.has(who), coordinator, curator: city.curators.has(who), inviter, invites: coordinator || inviter };
  };
  const signed = async (act: Act): Promise<void> => {
    await signAct(ctx, act);
    await load();
  };
  /**
   * A word for the city's card (card.ts): signed by a coordinator in office, to the city, with the fields to change.
   * It waits on the device while the city cannot be reached; the city's host signs the card with it once it comes.
   */
  const changeCard = async (fields: Record<string, string>): Promise<void> => {
    if (!standing().coordinator) throw new Error("只有协调者能改城的资料。");
    const change = changeOf(fields);
    if (!change) throw new Error("城的资料里放不下这些内容。");
    const now = ctx.clock.now();
    await ctx.store.write({ type: ASK_TYPE, key: newKey(now, Object.keys(change).join()), to: ctx.city.now().did, body: { ...change } });
    await load();
  };

  return {
    get me() {
      return me();
    },
    settled: () => read !== undefined || (ctx.city.now().loaded && ctx.city.now().did === ""),
    mine() {
      const s = standing();
      return read && (s.coordinator || (s.inviter && s.resident)) ? [read.city] : [];
    },
    city: () => read?.city ?? null,
    resident: () => standing().resident,
    standing,
    log: (c: EmbassyCity) => (read && read.city.id === c.id ? read.log : []),
    admitOf: (c: EmbassyCity, who: string) => c.admits.filter((a) => a.links[2] === who).at(-1),
    onChange(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    load: reload,

    async invite() {
      const { did } = ctx.city.now();
      const who = me();
      const now = ctx.clock.now();
      const fresh = await readTown(ctx.store, did);
      if (who === "" || !mayInvite(fresh, who)) throw new Error("只有邀请人和协调者能邀请。");
      // 32 bytes from the kernel: the hash is public, so the secret must not be guessable.
      const secret = ctx.random.bytes(32);
      const key = newKey(now, who);
      await ctx.store.write({ type: INVITE_TYPE, key, to: did, body: { hash: sha256(secret) } });
      const [written] = await ctx.store.query({ to: did, type: INVITE_TYPE, by: who, key });
      if (!written) throw new Error("邀请已签出，但没有读回来。");
      const code = `${written.cid}.${toHex(secret)}`;
      await ctx.data.write(SECRET_TYPE, key, { cid: String(written.cid), secret: toHex(secret) });
      await load();
      return { key: String(written.cid), code };
    },
    async codeOf(inv: EmbassyInvite) {
      const key = keys.get(inv.id);
      if (key === undefined) return undefined;
      const kept = (await ctx.data.read(SECRET_TYPE)).find((item) => item.key === key)?.value;
      const secret = typeof kept?.secret === "string" ? kept.secret : undefined;
      // A secret that does not hash to what the invitation carries is not this invitation's.
      if (secret === undefined || inv.by !== me() || !/^[0-9a-f]{64}$/.test(secret)) return undefined;
      return `${inv.id}.${toHex(fromHex(secret))}`;
    },
    async revoke(inv: EmbassyInvite) {
      // specs/city.md: "The signer withdraws it by removing it." A record is removed only by the one who signed it.
      if (inv.by !== me())
        throw new Error("只有开这份邀请的人能撤回：pol has no way for a coordinator to withdraw another person's invitation");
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
    leave: () => signed(leave),

    decline: async () => {
      throw missing("record for declining a join (specs/city.md): a join waits until it is admitted");
    },
    seat: async () => {
      throw missing("named visa for a person not here yet: an invitation carries only the hash of its secret");
    },
    inviteMany: async () => {
      throw missing("invitation for more than one person or with an end date: one invitation admits one person (specs/city.md)");
    },
    veto: async () => {
      throw missing("veto: no one holds a single deciding vote (specs/city.md rule 5)");
    },
    object: async () => {
      throw missing("record for objecting to a proposal");
    },
    edit: (field, value) => changeCard({ [field]: value }),
    logo: (src) => changeCard({ logo: src }),
    setApplyNote: async () => {
      throw missing("application note: whether joins are admitted at once is the host's config (admit: open or manual)");
    },
    rename: async () => {
      throw missing("record for a coordinator to name a resident");
    },
    rekey: async () => {
      throw missing("record for moving a resident to a new identity");
    },
    setOpen: async () => {
      throw missing("listing at the server's door or short names for cities: the host's config names the city");
    },
    setHome: async () => {
      throw missing("server of a city's own: the city's DID document names its host");
    },
    setKey: async () => {
      throw missing("city API keys on the host");
    },
    probeKey: async () => {
      throw missing("city API keys on the host");
    },
    ally: async () => {
      throw missing("alliances between cities");
    },
    found: async () => {
      throw missing("way to found a city from a device: the operator makes one on the host");
    },
    saveProgram: async () => {
      throw missing("residency programmes");
    },
    cohort: async () => {
      throw missing("residency programmes");
    },
  };
}
