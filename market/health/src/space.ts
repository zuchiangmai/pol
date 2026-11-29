import type { AppContext, Local } from "@pol/app-kit";
import type { HealthModel } from "./model.ts";

type Ctx = AppContext<"clock" | "data" | "random">;

interface Kinds {
  readonly Secrets: Local<{ readonly key: Uint8Array }>;
  readonly Scratch: Local<{ readonly json: string }>;
}

const SECRET_AT = "box";
const SECRET_BYTES = 32;

export function healthOf(ctx: Ctx, kinds: Kinds): HealthModel {
  const { Secrets, Scratch } = kinds;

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
