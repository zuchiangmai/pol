// What 健康 hands to the view that came with pol (V0.2's health app,
// packages/ui/src/views/health/). The view keeps the person's health data in
// its own encrypted database on this device; from the app it takes what
// V0.2's kernel gave it:
// - who the person is (their DID) and the city;
// - the health space's secret, where V0.2's box key stood: 32 random bytes
//   kept with ctx.data in the health space (health/secret), made the first
//   time the view asks, never written to a record;
// - V0.2's scratch, kept with ctx.data in the health space (health/scratch);
// - V0.2's os.detach: requests to the health backend signed as the person, as
//   signed envelopes (@pol/app-kit/envelope) of health/key, health/self and
//   health/seca, signed on the spot and never written;
// - a staff member's signature in a result the backend's inbox brings, checked
//   against their DID document (ctx.store.verify).
// Reading is done ahead into memory, so the view never waits; `watch` says
// when it changed. The compartment has no clock of its own; time is ctx.clock's.
//

import { type AppContext, type Local, notYet } from "@pol/app-kit";
import { openEnvelope, signEnvelope } from "@pol/app-kit/envelope";
import type { HealthApi } from "@pol/app-kit/views/health";

type Ctx = AppContext<"store" | "city" | "clock" | "data" | "random" | "keys">;

export interface Kinds {
  readonly Secrets: Local<{ readonly key: Uint8Array }>;
  readonly Scratch: Local<{ readonly json: string }>;
}

/** The types health signs for the backend (index.ts grants them; none is sensitive, so no dialog). */
export const SIGNED = ["health/key", "health/self", "health/seca"] as const;

/** The item the secret is kept under. */
export const SECRET_AT = "box";
const SECRET_BYTES = 32;

interface Read {
  readonly city: { readonly id: string; readonly name: string };
}

export function healthOf(ctx: Ctx, kinds: Kinds): HealthApi {
  const { Secrets, Scratch } = kinds;
  const listeners = new Set<() => void>();
  let read: Read | undefined;
  let reading = false;
  let again = false;

  const say = (): void => {
    for (const listener of [...listeners]) listener();
  };

  const load = async (): Promise<void> => {
    // One reading at a time; a change that comes meanwhile is read once more after it.
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    try {
      const view = await ctx.city.refresh();
      read = { city: { id: view.did, name: view.label } };
    } finally {
      reading = false;
    }
    say();
    if (again) {
      again = false;
      await load();
    }
  };
  const reload = (): void => void load().catch(() => undefined);
  const stop = ctx.store.watch({}, reload);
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
    get me() {
      return ctx.city.now().me;
    },
    city: () => read?.city ?? null,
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
    async detach(type, body) {
      if (!(SIGNED as readonly string[]).includes(type)) throw new Error(`health does not sign ${type}`);
      const me = ctx.city.now().me;
      if (!me) throw notYet("the person has no identity on this device yet");
      return signEnvelope((input, b) => ctx.keys.sign(input, b), me, type, ctx.clock.now(), body);
    },
    async openResult(env) {
      const o = await openEnvelope(env, "health/result", (header) => ctx.store.verify(header));
      if (!o.ok) return o;
      return typeof o.body.h === "string" ? { ok: true, by: o.by, h: o.body.h } : { ok: false, why: "bad" };
    },
    load: reload,
    watch(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
