import { description, QUOTA_LOG_TYPE } from "@pol/contract/svc/quota";
import type {} from "@pol/host/cities";
import type {} from "@pol/host/quota";
import type {} from "@pol/host/registry";
import { isWho, operatedCity, type Provider, provider, type Quota, SvcFailure, type Who, ward } from "@pol/svc-kit";
import { isDid, randomKey, type ValueMap } from "@pol/zu";
import type { Context } from "cordis";
import { budgets, edit, usage } from "./ai.ts";

export { description };

export const name = "quota";
export const inject = ["svc", "cities", "quota"];

export interface QuotaProviderOptions {
  readonly quota: Quota;
  readonly is: (asker: string | undefined, who: Who) => boolean;
  readonly members?: () => Iterable<string>;
  readonly logged?: (body: ValueMap) => void;
}

const DENY = "only coordinators see and change the city's quotas";

function limitOf(v: unknown): number | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) throw new SvcFailure("bad", "a limit is a whole number from 0");
  return v;
}

export function quotaProvider(opts: QuotaProviderOptions): Provider {
  const { quota, is } = opts;
  const personal = ward(is, ["resident", "coordinator"], "Sign in as a resident to see AI usage.");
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
      async "ai-usage"(input, ctx) {
        return usage(quota, ctx.asker, input);
      },
      async "ai-budgets"(input, ctx) {
        need(ctx.asker);
        return budgets(quota, input);
      },
      async "preview-ai-budget"(input, ctx) {
        return edit(opts, need(ctx.asker), input, false);
      },
      async "set-ai-budget"(input, ctx) {
        return edit(opts, need(ctx.asker), input, true);
      },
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
    (asker) => coord.allows(asker) || (quota.ai !== undefined && personal.allows(asker)),
    {
      "ai-usage": personal,
      "ai-budgets": coord,
      "preview-ai-budget": coord,
      "set-ai-budget": coord,
      overview: coord,
      people: coord,
      person: coord,
      "set-limit": coord,
      reset: coord,
    },
  );
}

export function apply(ctx: Context): void {
  if (ctx.cities.city() === undefined) return;
  const city = operatedCity(ctx, name);
  const log = ctx.logger(name);
  ctx.svc.provide(
    city,
    quotaProvider({
      quota: ctx.quota.city,
      members: () => ctx.cities.state(city).residents,
      is: (asker, who) => isWho(ctx, city, asker, who),
      logged: (body) =>
        void ctx.cities.put(QUOTA_LOG_TYPE, randomKey(), body).then((word) => {
          if (word !== "ok") log.warn("the city did not log a quota change: %s", word);
        }),
    }),
  );
}
