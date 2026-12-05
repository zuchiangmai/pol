import { description, QUOTA_LOG_TYPE } from "@pol/contract/svc/quota";
import type {} from "@pol/host/cities";
import type {} from "@pol/host/quota";
import type {} from "@pol/host/registry";
import { isWho, operatedCity, type Provider, provider, type Quota, SvcFailure, type Who, ward } from "@pol/svc-kit";
import { isDid, randomKey, type ValueMap } from "@pol/zu";
import type { Context } from "cordis";

export { description };

export const name = "quota";
export const inject = ["svc", "cities", "quota"];

export interface QuotaProviderOptions {
  readonly quota: Quota;
  readonly is: (asker: string | undefined, who: Who) => boolean;
  /** Writes what a coordinator changed into the city's log. */
  readonly logged?: (body: ValueMap) => void;
}

const DENY = "only coordinators see and change the city's quotas";

function limitOf(v: unknown): number | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) throw new SvcFailure("bad", "a limit is a whole number from 0");
  return v;
}

/** The coordinator-only `quota` provider for `zu-svc`, over the city's meters. */
export function quotaProvider(opts: QuotaProviderOptions): Provider {
  const { quota, is } = opts;
  const coord = ward(is, ["coordinator"], DENY);
  const need = (asker: string | undefined): string => {
    if (asker === undefined || !is(asker, "coordinator")) throw new SvcFailure("deny", DENY);
    return asker;
  };
  const overview = () => ({ now: quota.now(), ...quota.overview() });
  const person = (did: string) => {
    if (!isDid(did)) throw new SvcFailure("bad", "give a DID");
    return { did, ...quota.person(did) };
  };
  return provider(
    description,
    {
      async overview(_input, ctx) {
        need(ctx.asker);
        return overview();
      },
      async people(_input, ctx) {
        need(ctx.asker);
        return { people: quota.people() };
      },
      async person(input, ctx) {
        need(ctx.asker);
        return person(input.did.trim());
      },
      async "set-limit"(input, ctx) {
        const by = need(ctx.asker);
        const perPerson = limitOf(input.perPerson);
        const perCity = limitOf(input.perCity);
        quota.setLimit(input.meter, { ...(perPerson === undefined ? {} : { perPerson }), ...(perCity === undefined ? {} : { perCity }) });
        opts.logged?.({
          by,
          act: "limit",
          meter: input.meter,
          ...(perPerson === undefined ? {} : { perPerson }),
          ...(perCity === undefined ? {} : { perCity }),
        });
        return overview();
      },
      async reset(input, ctx) {
        const by = need(ctx.asker);
        const did = input.did.trim();
        if (!isDid(did)) throw new SvcFailure("bad", "give a DID");
        const meter = typeof input.meter === "string" && input.meter !== "" ? input.meter : undefined;
        const cleared = quota.reset(did, meter);
        if (cleared.length > 0) opts.logged?.({ by, act: "reset", to: did, meters: cleared });
        return person(did);
      },
    },
    (asker) => is(asker, "coordinator"),
    { overview: coord, people: coord, person: coord, "set-limit": coord, reset: coord },
  );
}

/** Offers the `quota` service when the host operates a city; a host with none has no quotas to show. */
export function apply(ctx: Context): void {
  if (ctx.cities.city() === undefined) return;
  const city = operatedCity(ctx, name);
  const log = ctx.logger(name);
  ctx.svc.provide(
    city,
    quotaProvider({
      quota: ctx.quota.city,
      is: (asker, who) => isWho(ctx, city, asker, who),
      logged: (body) =>
        void ctx.cities.put(QUOTA_LOG_TYPE, randomKey(), body).then((word) => {
          if (word !== "ok") log.warn("the city did not log a quota change: %s", word);
        }),
    }),
  );
}
