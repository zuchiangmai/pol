import type {} from "@pol/boot";
import { podScope } from "@pol/contract/pod";
import type {} from "@pol/device";
import type { Context } from "cordis";

export const name = "pod-session";
export const inject = ["loader", "keys", "nodeStorage"];

export async function apply(ctx: Context) {
  const loader = ctx.loader;
  const config = loader.store.city?.options.config;
  const city = config && typeof config === "object" && "city" in config && typeof config.city === "string" ? config.city : "";
  const open = async (did: string | undefined, homeCity: string | undefined) => {
    const scope = podScope(did, city, Boolean(homeCity && city !== homeCity));
    ctx.nodeStorage.restorePod(scope, city);
    for (const id of ["store", "data", "files"] as const) {
      const row = loader.store[id]?.options;
      if (!row || row.disabled) continue;
      const current = row.config && typeof row.config === "object" ? row.config : {};
      await loader.update(id, { config: { ...current, ...scope[id] } });
    }
    return ctx.provide("activePod", scope);
  };
  let active = ctx.keys.did();
  const initial = ctx.get("identity", false)?.sources.identity.getSnapshot().active;
  let close = await open(active, initial?.homeCity ?? undefined);
  let pending = Promise.resolve();
  ctx.provide("podSession", {
    activate(did: string | undefined, change: () => void, homeCity?: string) {
      const transition = pending.then(async () => {
        if (did === active) {
          change();
          return;
        }
        await close();
        change();
        close = await open(did, homeCity);
        await loader.await();
        if (!ctx.get("store", false)) throw new Error("The active account's record store could not be opened.");
        active = did;
      });
      pending = transition.catch(() => undefined);
      return transition;
    },
    settle: () => pending,
  });
}
