import type {} from "@pol/boot";
import { type PodScope, podScope } from "@pol/contract/pod";
import type {} from "@pol/device";
import type { Context } from "cordis";

export const name = "pod-session";
export const inject = ["loader", "keys", "nodeStorage"];

const databases = ["store", "data", "files"] as const;

interface MountedPod {
  readonly scope: PodScope;
  readonly close: () => void;
}

export async function apply(ctx: Context) {
  const loader = ctx.loader;
  const config = loader.store.city?.options.config;
  const city = config && typeof config === "object" && "city" in config && typeof config.city === "string" ? config.city : "";
  const open = async (did: string | undefined, homeCity: string | undefined, change?: () => void): Promise<MountedPod> => {
    const scope = podScope(did, city, Boolean(homeCity && city !== homeCity));
    ctx.nodeStorage.restorePod(scope, city);
    for (const id of databases) {
      const row = loader.store[id]?.options;
      if (!row || row.disabled) continue;
      const current = row.config && typeof row.config === "object" ? row.config : {};
      await loader.update(id, { config: { ...current, ...scope[id] } });
    }
    change?.();
    return { scope, close: ctx.provide("activePod", scope) };
  };
  const initial = ctx.get("identity", false)?.sources.identity.getSnapshot().active;
  let mounted: MountedPod | undefined = await open(ctx.keys.did(), initial?.homeCity ?? undefined);
  let pending = Promise.resolve();
  ctx.provide("podSession", {
    activate(did: string | undefined, change: () => void, homeCity?: string) {
      pending = pending
        .catch(() => undefined)
        .then(async () => {
          if (mounted && did === mounted.scope.did) {
            change();
            return;
          }
          const previous = mounted;
          mounted = undefined;
          try {
            await previous?.close();
            mounted = await open(did, homeCity, change);
            await loader.await();
            for (const id of databases) {
              const row = loader.store[id]?.options;
              if (row && !row.disabled && !ctx.get(id, false)) throw new Error(`Could not open ${id} for the active account.`);
            }
          } catch (error) {
            const failed = mounted;
            mounted = undefined;
            ctx.keys.unload();
            await failed?.close();
            throw error;
          }
        });
      return pending;
    },
    settle: () => pending,
  });
}
