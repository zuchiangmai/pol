// 健康's model (model.ts), handed to the page with ctx.views.show and drawn by the interface plugin (client/). The
// page keeps the person's health data in its own encrypted database on this device; from the app it takes:
// - who the person is (their DID) and the city, as sources;
// - the health space's secret: 32 random bytes kept with ctx.data in the health space (health/secret), made the
//   first time the page asks, never written to a record;
// - the scratch, kept with ctx.data in the health space (health/scratch).
// The page signs its requests to the health backend itself, with the health account kept in that scratch.
// Reading is done ahead into memory, so the page never waits. The compartment has no clock of its own; time is
// ctx.clock's.

import { type AppContext, cell, type Local } from "@pol/app-kit";
import type { HealthModel } from "./model.ts";

type Ctx = AppContext<"store" | "city" | "clock" | "data" | "random">;

export interface Kinds {
  readonly Secrets: Local<{ readonly key: Uint8Array }>;
  readonly Scratch: Local<{ readonly json: string }>;
}

/** The item the secret is kept under. */
export const SECRET_AT = "box";
const SECRET_BYTES = 32;

interface Read {
  readonly city: { readonly id: string; readonly name: string };
}

export function healthOf(ctx: Ctx, kinds: Kinds): HealthModel {
  const { Secrets, Scratch } = kinds;
  const me = cell<string | undefined>(ctx.city.now().me);
  const city = cell<Read["city"] | null>(null);
  let reading = false;
  let again = false;

  const load = async (): Promise<void> => {
    // One reading at a time; a change that comes meanwhile is read once more after it.
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    try {
      const view = await ctx.city.refresh();
      const was = city.getSnapshot();
      if (was?.id !== view.did || was.name !== view.label) city.set({ id: view.did, name: view.label });
      me.set(view.me);
    } finally {
      reading = false;
    }
    if (again) {
      again = false;
      await load();
    }
  };
  const reload = (): void => void load().catch(() => undefined);
  const stop = ctx.city.source.subscribe(reload);
  ctx.effect(() => stop, "health.space");
  reload();

  // The secret is made once: two first asks at the same time get the same bytes.
  let making: Promise<Uint8Array> | undefined;
  const secret = (): Promise<Uint8Array> => {
    making ??= (async () => {
      const kept = (await Secrets.list(ctx.data)).find((item) => item.key === SECRET_AT);
      if (kept) return kept.value.key;
      const key = ctx.random.bytes(SECRET_BYTES);
      await Secrets.put(ctx.data, SECRET_AT, { key });
      return key;
    })();
    making.catch(() => {
      making = undefined;
    });
    return making.then((key) => key.slice());
  };

  return {
    sources: { me, city },
    secret,
    scratch: {
      async get(key) {
        return (await Scratch.list(ctx.data)).find((item) => item.key === key)?.value.json;
      },
      async set(key, json) {
        if (json === undefined) await ctx.data.remove(Scratch.type, key);
        else await Scratch.put(ctx.data, key, { json });
      },
    },
    load: reload,
  };
}
