// 健康's model (model.ts), handed to the page with ctx.views.show and drawn by the interface plugin (client/). The
// page keeps the person's health data in its own encrypted database on this device; from the app it takes only:
// - the health space's secret: 32 random bytes kept with ctx.data in the health space (health/secret), made the
//   first time the page asks, never written to a record;
// - the scratch, kept with ctx.data in the health space (health/scratch).
// The page signs its requests to the health backend itself, with the health account kept in that scratch.

import type { AppContext, Local } from "@pol/app-kit";
import type { HealthModel } from "./model.ts";

type Ctx = AppContext<"clock" | "data" | "random">;

export interface Kinds {
  readonly Secrets: Local<{ readonly key: Uint8Array }>;
  readonly Scratch: Local<{ readonly json: string }>;
}

/** The item the secret is kept under. */
export const SECRET_AT = "box";
const SECRET_BYTES = 32;

export function healthOf(ctx: Ctx, kinds: Kinds): HealthModel {
  const { Secrets, Scratch } = kinds;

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
    sources: {},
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
  };
}
