import { cell, newKey, type Source } from "@pol/app-kit";
import type { AppStore, CallOutput, CityServices } from "@pol/contract/app";
import {
  AI_BUDGET_MAX_MICROS,
  type AiBudgetEdit,
  type AiBudgetPreview,
  type AiBudgetQuery,
  type AiBudgets,
  QUOTA_GRANT_TYPE,
} from "@pol/contract/svc/quota";
import type { ServiceClient } from "@pol/zu";

export const QUOTA_SERVICE = "svc.quota";
export const TALK_GRANT_TYPE = "talk/grant";

type Wire<C extends "overview" | "people" | "person"> = CallOutput<"svc.quota", C>;
type Int = number | bigint;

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

export interface QuotaPersonRow {
  readonly did: string;
  readonly resident: boolean;
  readonly full: readonly string[];
  readonly grants: number;
  readonly monthMicros: number;
}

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

const personOf = (p: Wire<"person">, resolve: (did: string) => string): QuotaPerson => ({
  did: resolve(p.did),
  resident: p.resident,
  meters: p.meters.map((u) => ({ key: u.key, used: n(u.used), limit: n(u.limit), granted: n(u.granted), full: u.full })),
  grants: p.grants.map((g) => ({
    id: g.id,
    type: g.type,
    by: g.by,
    key: g.key,
    to: resolve(g.to),
    service: g.service,
    meter: g.meter,
    amount: n(g.amount),
    until: n(g.until),
  })),
});

const rowOf = (p: Wire<"people">["people"][number], resolve: (did: string) => string): QuotaPersonRow => ({
  did: resolve(p.did),
  resident: p.resident,
  full: p.full,
  grants: n(p.grants),
  monthMicros: n(p.monthMicros),
});

export interface EmbassyQuota {
  readonly offered: boolean;
  readonly now: number;
  readonly meters: readonly QuotaMeter[];
  readonly grants: number;
  readonly monthMicros: number;
  readonly people: readonly QuotaPersonRow[];
  readonly person?: QuotaPerson;
  readonly answered: boolean;
}

export interface QuotaGrantIn {
  readonly to: string;
  readonly meter: string;
  readonly amount: number;
  readonly until: number;
}

export interface AiBudgetActions {
  aiBudgets(input: AiBudgetQuery): Promise<AiBudgets>;
  previewAiBudget(input: AiBudgetEdit): Promise<AiBudgetPreview>;
  setAiBudget(input: AiBudgetEdit): Promise<AiBudgetPreview>;
}

interface EmbassyQuotaModel extends AiBudgetActions {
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

const SCALE: Readonly<Record<string, number>> = { seconds: 60, bytes: 1_000_000, "usd-micros": 1_000_000 };
const scale = (unit: string): number => SCALE[unit] ?? 1;

export const shownIn = (n: number, unit: string): number => Math.round((n / scale(unit)) * 100) / 100;

export const nativeOf = (n: number, unit: string): number => Math.round(n * scale(unit));

const EMPTY: EmbassyQuota = { offered: false, now: 0, meters: [], grants: 0, monthMicros: 0, people: [], answered: false };
const DID = /^did:[a-z]+:[a-zA-Z0-9._:%-]*[a-zA-Z0-9._-]$/;
const MICROS_PER_CENT = 10_000;

export function quotaOf(
  ctx: QuotaCtx,
  city: () => string,
  me: () => string,
  coordinator: () => boolean,
  resolve: (did: string) => string = (did) => did,
): EmbassyQuotaModel {
  const source = cell<EmbassyQuota>(EMPTY);
  const bridge = (): Bridge => {
    const got = ctx[QUOTA_SERVICE];
    if (!got) throw new Error("This server doesn’t count quotas.");
    if (!coordinator()) throw new Error("Only coordinators can change quotas.");
    return got;
  };
  const put = (next: Partial<EmbassyQuota>): void => source.set({ ...source.getSnapshot(), ...next });
  const readPerson = async (did: string): Promise<void> => {
    const target = resolve(did);
    put({ person: personOf(await bridge().call("person", { did: target }), resolve) });
  };
  const read = async (): Promise<void> => {
    if (!ctx[QUOTA_SERVICE] || !coordinator()) {
      source.set({ ...EMPTY, answered: true });
      return;
    }
    if (!source.getSnapshot().offered) put({ offered: true });
    const [overview, people] = await Promise.all([bridge().call("overview", {}), bridge().call("people", {})]);
    const byDid = new Map<string, QuotaPersonRow>();
    for (const raw of people.people) {
      const row = rowOf(raw, resolve);
      const prev = byDid.get(row.did);
      if (!prev) {
        byDid.set(row.did, row);
      } else {
        byDid.set(row.did, {
          did: row.did,
          resident: prev.resident || row.resident,
          full: [...new Set([...prev.full, ...row.full])],
          grants: prev.grants + row.grants,
          monthMicros: prev.monthMicros + row.monthMicros,
        });
      }
    }
    put({ offered: true, answered: true, ...overviewOf(overview), people: [...byDid.values()] });
  };
  const after = async (did: string): Promise<void> => {
    await Promise.all([read(), readPerson(did)]);
  };
  return {
    source,
    aiBudgets: (input) => bridge().call("ai-budgets", input),
    previewAiBudget: (input) => bridge().call("preview-ai-budget", input),
    setAiBudget: (input) => bridge().call("set-ai-budget", input),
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
      const target = resolve(did);
      put({ person: personOf(await bridge().call("reset", { did: target }), resolve) });
      await read();
    },
    async grant({ to, meter, amount, until }) {
      bridge();
      const target = resolve(to);
      if (meter === "ai.spend" && target === resolve(me())) throw new Error("Ask another coordinator to add credit.");
      const m = source.getSnapshot().meters.find((x) => x.key === meter);
      if (!m) throw new Error("This quota is no longer counted.");
      if (!DID.test(target)) throw new Error("This isn’t a DID.");
      if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error("Enter an amount above zero.");
      if (meter === "ai.spend" && amount > AI_BUDGET_MAX_MICROS) throw new Error("The credit exceeds the supported amount.");
      if (until <= ctx.clock.now()) throw new Error("Choose a date after today.");
      const talk = m.grantType === TALK_GRANT_TYPE;
      const cents = Math.round(amount / MICROS_PER_CENT);
      if (talk && cents <= 0) throw new Error("Enter an amount above zero.");
      await ctx.store.write({
        type: talk ? TALK_GRANT_TYPE : QUOTA_GRANT_TYPE,
        key: newKey(ctx.clock.now(), `${target}${meter}`),
        to: city(),
        body: talk ? { to: target, cents, until } : { to: target, service: m.service, meter: m.id, amount, until },
        confirmed: true,
      });
      await after(target);
    },
    async revoke(grant) {
      bridge();
      if (grant.by !== me()) throw new Error("Only the coordinator who gave this can take it back.");
      await ctx.store.remove({ type: grant.type, key: grant.key, to: city() });
      await after(resolve(grant.to));
    },
  };
}
