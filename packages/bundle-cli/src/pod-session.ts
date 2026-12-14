import type {} from "@pol/boot";
import { type PodScope, podScope } from "@pol/contract/pod";
import type {} from "@pol/device";
import type { Context } from "cordis";

export const name = "pod-session";
export const inject = ["loader", "keys", "nodeStorage"];

const databases = ["store", "data", "files"] as const;

interface MountedPod {
  readonly scope: PodScope;
  readonly close: () => Promise<void>;
}

function samePodScope(a: PodScope, b: PodScope): boolean {
  return (
    a.did === b.did &&
    a.appsKey === b.appsKey &&
    a.placesKey === b.placesKey &&
    a.fsDbName === b.fsDbName &&
    a.store.keep === b.store.keep &&
    a.store.name === b.store.name &&
    a.files.keep === b.files.keep &&
    a.files.name === b.files.name &&
    a.data.keep === b.data.keep &&
    a.data.name === b.data.name
  );
}

export async function apply(ctx: Context) {
  const loader = ctx.loader;
  let disposed = false;
  ctx.effect(
    () => () => {
      disposed = true;
    },
    "podSession.lifecycle",
  );
  const currentCity = (): string => {
    const config = loader.store.city?.options.config;
    return config && typeof config === "object" && "city" in config && typeof config.city === "string" ? config.city : "";
  };
  const scopeFor = (did: string | undefined, homeCity: string | undefined): { readonly city: string; readonly scope: PodScope } => {
    const city = currentCity();
    return { city, scope: podScope(did, city, Boolean(homeCity && city !== homeCity)) };
  };
  const open = async (did: string | undefined, homeCity: string | undefined, change?: () => void): Promise<MountedPod> => {
    const { city, scope } = scopeFor(did, homeCity);
    ctx.nodeStorage.restorePod(scope, city);
    for (const id of databases) {
      const row = loader.store[id]?.options;
      if (!row || row.disabled) continue;
      const current = row.config && typeof row.config === "object" ? row.config : {};
      await loader.update(id, { config: { ...current, ...scope[id] } });
      if (disposed) return { scope, close: async () => {} };
    }
    change?.();
    if (disposed) return { scope, close: async () => {} };
    const closeIdempotency = ctx.effect(
      () => () => {
        ctx.nodeStorage.closeIdempotencyStores();
      },
      `podSession.idempotency(${scope.appsKey || "visitor"})`,
    );
    const closePod = ctx.provide("activePod", scope);
    return {
      scope,
      close: async () => {
        await closePod();
        closeIdempotency();
      },
    };
  };
  const initial = ctx.get("identity", false)?.sources.identity.getSnapshot().active;
  let mounted: MountedPod | undefined = await open(ctx.keys.did(), initial?.homeCity ?? undefined);
  let pending = Promise.resolve();
  ctx.provide("podSession", {
    activate(did: string | undefined, change: () => void, homeCity?: string) {
      pending = pending
        .catch(() => undefined)
        .then(async () => {
          if (disposed) return;
          const { scope: nextScope } = scopeFor(did, homeCity);
          if (mounted && samePodScope(mounted.scope, nextScope)) {
            change();
            return;
          }
          const previous = mounted;
          mounted = undefined;
          try {
            await previous?.close();
            if (disposed) return;
            mounted = await open(did, homeCity, change);
            await loader.await();
            if (disposed) return;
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
