import { cell, newKey, type Source } from "@pol/app-kit";
import type { AppStore, CallOutput, CityServices } from "@pol/contract/app";
import { QUOTA_GRANT_TYPE } from "@pol/contract/svc/quota";
import type { ServiceClient } from "@pol/zu";

/** The coordinators' quota service of the city's host. */
export const QUOTA_SERVICE = "svc.quota";
/** ZuTalk's own grant of money, which its meter of money is granted as: `{ to, cents, until }`. */
export const TALK_GRANT_TYPE = "talk/grant";

type Wire<C extends "overview" | "people" | "person"> = CallOutput<"svc.quota", C>;
type Int = number | bigint;

/** One meter a service of the city registered, as the host counts it now. */
export interface QuotaMeter {
  readonly key: string;
  readonly service: string;
  readonly id: string;
  readonly label: string;
  readonly unit: string;
  readonly window: string;
  readonly perPerson: number;
  readonly perCity?: number;
  readonly basePerPerson: number;
  readonly basePerCity?: number;
  readonly overridden: boolean;
  readonly editable: boolean;
  readonly grantType: string;
  readonly cityUsed: number;
  readonly full: number;
  readonly monthMicros?: number;
}

/** One person in the list of who used, spent or was granted something this month. */
export interface QuotaPersonRow {
  readonly did: string;
  readonly resident: boolean;
  readonly full: readonly string[];
  readonly grants: number;
  readonly monthMicros: number;
}

/** A grant in force, as the host read it from its record. */
export interface QuotaGrant {
  readonly id: string;
  readonly type: string;
  readonly by: string;
  readonly key: string;
  readonly to: string;
  readonly service: string;
  readonly meter: string;
  readonly amount: number;
  readonly until: number;
}

/** One person's count of every meter, and their active grants. */
export interface QuotaPerson {
  readonly did: string;
  readonly resident: boolean;
  readonly meters: readonly {
    readonly key: string;
    readonly used: number;
    readonly limit: number;
    readonly granted: number;
    readonly full: boolean;
  }[];
  readonly grants: readonly QuotaGrant[];
}

const n = (v: Int): number => Number(v);

const meterOf = (m: Wire<"overview">["meters"][number]): QuotaMeter => ({
  key: m.key,
  service: m.service,
  id: m.id,
  label: m.label,
  unit: m.unit,
  window: m.window,
  perPerson: n(m.perPerson),
  ...(m.perCity === undefined ? {} : { perCity: n(m.perCity) }),
  basePerPerson: n(m.basePerPerson),
  ...(m.basePerCity === undefined ? {} : { basePerCity: n(m.basePerCity) }),
  overridden: m.overridden,
  editable: m.editable,
  grantType: m.grantType,
  cityUsed: n(m.cityUsed),
  full: n(m.full),
  ...(m.monthMicros === undefined ? {} : { monthMicros: n(m.monthMicros) }),
});

const overviewOf = (o: Wire<"overview">) => ({
  now: n(o.now),
  meters: o.meters.map(meterOf),
  grants: n(o.grants),
  monthMicros: n(o.monthMicros),
});

const personOf = (p: Wire<"person">): QuotaPerson => ({
  did: p.did,
  resident: p.resident,
  meters: p.meters.map((u) => ({ key: u.key, used: n(u.used), limit: n(u.limit), granted: n(u.granted), full: u.full })),
  grants: p.grants.map((g) => ({
    id: g.id,
    type: g.type,
    by: g.by,
    key: g.key,
    to: g.to,
    service: g.service,
    meter: g.meter,
    amount: n(g.amount),
    until: n(g.until),
  })),
});

const rowOf = (p: Wire<"people">["people"][number]): QuotaPersonRow => ({
  did: p.did,
  resident: p.resident,
  full: p.full,
  grants: n(p.grants),
  monthMicros: n(p.monthMicros),
});

/** What the 额度 section shows: what the host said last, and what it could not say. */
export interface EmbassyQuota {
  /** Whether the host offers the quota service to this person. */
  readonly offered: boolean;
  readonly now: number;
  readonly meters: readonly QuotaMeter[];
  readonly grants: number;
  readonly monthMicros: number;
  readonly people: readonly QuotaPersonRow[];
  /** The person opened last; absent until one is. */
  readonly person?: QuotaPerson;
  /** Whether the overview was read at least once. */
  readonly answered: boolean;
}

/** A grant to give: `amount` in the meter's own unit, until a time in milliseconds. */
export interface QuotaGrantIn {
  readonly to: string;
  readonly meter: string;
  readonly amount: number;
  readonly until: number;
}

interface EmbassyQuotaModel {
  readonly source: Source<EmbassyQuota>;
  read(): Promise<void>;
  readPerson(did: string): Promise<void>;
  setLimit(meter: string, perPerson?: number, perCity?: number): Promise<void>;
  reset(did: string): Promise<void>;
  grant(input: QuotaGrantIn): Promise<void>;
  revoke(grant: QuotaGrant): Promise<void>;
}

type Bridge = ServiceClient<CityServices["svc.quota"]>;

interface QuotaCtx {
  readonly [QUOTA_SERVICE]?: Bridge | undefined;
  readonly store: Pick<AppStore, "write" | "remove">;
  readonly clock: { now(): number };
}

const EMPTY: EmbassyQuota = { offered: false, now: 0, meters: [], grants: 0, monthMicros: 0, people: [], answered: false };
const DID = /^did:[a-z]+:[a-zA-Z0-9._:%-]*[a-zA-Z0-9._-]$/;
const MICROS_PER_CENT = 10_000;

/** The quota part of 大使馆's model: reads go to the host's quota service, grants are records this device signs. */
export function quotaOf(ctx: QuotaCtx, city: () => string, me: () => string, coordinator: () => boolean): EmbassyQuotaModel {
  const source = cell<EmbassyQuota>(EMPTY);
  const bridge = (): Bridge => {
    const got = ctx[QUOTA_SERVICE];
    if (!got) throw new Error("This server doesn’t count quotas.");
    if (!coordinator()) throw new Error("Only coordinators can change quotas.");
    return got;
  };
  const put = (next: Partial<EmbassyQuota>): void => source.set({ ...source.getSnapshot(), ...next });
  const readPerson = async (did: string): Promise<void> => {
    put({ person: personOf(await bridge().call("person", { did })) });
  };
  const read = async (): Promise<void> => {
    if (!ctx[QUOTA_SERVICE] || !coordinator()) {
      source.set({ ...EMPTY, answered: true });
      return;
    }
    if (!source.getSnapshot().offered) put({ offered: true });
    const [overview, people] = await Promise.all([bridge().call("overview", {}), bridge().call("people", {})]);
    put({ offered: true, answered: true, ...overviewOf(overview), people: people.people.map(rowOf) });
  };
  const after = async (did: string): Promise<void> => {
    await Promise.all([read(), readPerson(did)]);
  };
  return {
    source,
    read,
    readPerson,
    async setLimit(meter, perPerson, perCity) {
      const overview = await bridge().call("set-limit", {
        meter,
        ...(perPerson === undefined ? {} : { perPerson }),
        ...(perCity === undefined ? {} : { perCity }),
      });
      put(overviewOf(overview));
      const person = source.getSnapshot().person;
      if (person) await readPerson(person.did);
    },
    async reset(did) {
      put({ person: personOf(await bridge().call("reset", { did })) });
      await read();
    },
    async grant({ to, meter, amount, until }) {
      bridge();
      const m = source.getSnapshot().meters.find((x) => x.key === meter);
      if (!m) throw new Error("This quota is no longer counted.");
      if (!DID.test(to)) throw new Error("This isn’t a DID.");
      if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error("Enter an amount above zero.");
      if (until <= ctx.clock.now()) throw new Error("Choose a date after today.");
      const talk = m.grantType === TALK_GRANT_TYPE;
      const cents = Math.round(amount / MICROS_PER_CENT);
      if (talk && cents <= 0) throw new Error("Enter an amount above zero.");
      await ctx.store.write({
        type: talk ? TALK_GRANT_TYPE : QUOTA_GRANT_TYPE,
        key: newKey(ctx.clock.now(), `${to}${meter}`),
        to: city(),
        body: talk ? { to, cents, until } : { to, service: m.service, meter: m.id, amount, until },
        confirmed: true,
      });
      await after(to);
    },
    async revoke(grant) {
      bridge();
      if (grant.by !== me()) throw new Error("Only the coordinator who gave this can take it back.");
      await ctx.store.remove({ type: grant.type, key: grant.key, to: city() });
      await after(grant.to);
    },
  };
}
