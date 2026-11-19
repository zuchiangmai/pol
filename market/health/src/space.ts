// What 健康 hands to the view that came with pol (V0.2's health app,
// packages/ui/src/views/health/). The view keeps the person's health data in
// its own encrypted database on this device; from the app it takes what
// V0.2's kernel gave it:
// - who the person is (their DID) and the city;
// - the health space's secret, where V0.2's box key stood: 32 random bytes
//   kept with ctx.data in the health space (health/secret), made the first
//   time the view asks, never written to a record;
// - V0.2's scratch, kept with ctx.data in the health space (health/scratch);
// and the records health exchanges with the city's desk:
// - health/key: the person's public key for results, to the city;
// - health/result: a result a desk sealed to that key, read here when its
//   signer holds an office the app trusts;
// - health/receipt: the person's word that a result arrived.
// Reading is done ahead into memory, so the view never waits; `watch` says
// when it changed. The compartment has no clock of its own; time is ctx.clock's.

import { type AppContext, type Item, type Local, newKey, type RecordType } from "@pol/app-kit";
import type { HealthApi, HealthKey, HealthResult } from "@pol/app-kit/views/health";

type Ctx = AppContext<"store" | "city" | "clock" | "data" | "random">;

export interface KeyBody {
  readonly pk: string;
}
export interface ResultBody {
  readonly to: string;
  readonly ct: string;
}
export interface ReceiptBody {
  readonly result: string;
}

export interface Kinds {
  readonly Keys: RecordType<KeyBody>;
  readonly Results: RecordType<ResultBody>;
  readonly Receipts: RecordType<ReceiptBody>;
  readonly Secrets: Local<{ readonly key: Uint8Array }>;
  readonly Scratch: Local<{ readonly json: string }>;
}

/** The record key the person's public key is kept at: one key per person, published again over itself. */
export const KEY_AT = "x25519";
/** The item the secret is kept under. */
export const SECRET_AT = "box";
const SECRET_BYTES = 32;

/** The id the view knows a result by: its signer and its record key. */
export const resultId = (r: Item<ResultBody>): string => `${r.by}~${r.key}`;

/**
 * Who may send a person a result. For now the city's coordinators: pol has no
 * lab office yet; this ends when the city names one (ARCHITECTURE.md, 检测室).
 */
export const trusted = (holders: { readonly coordinator: readonly string[] }): ReadonlySet<string> => new Set(holders.coordinator);

interface Read {
  readonly me: string | undefined;
  readonly city: { readonly id: string; readonly name: string };
  readonly key: HealthKey | null;
  readonly results: readonly HealthResult[];
}

export function healthOf(ctx: Ctx, kinds: Kinds): HealthApi {
  const { Keys, Results, Receipts, Secrets, Scratch } = kinds;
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
      const me = view.me;
      const may = trusted(view.holders);
      const [keys, results, receipts] = me
        ? await Promise.all([
            Keys.list(ctx.store, { to: view.did }),
            Results.list(ctx.store, { to: view.did }),
            Receipts.list(ctx.store, { to: view.did }),
          ])
        : [[], [], []];
      const mine = keys.find((k) => k.by === me && k.key === KEY_AT);
      const got = new Set(receipts.filter((r) => r.by === me).map((r) => r.body.result));
      read = {
        me,
        city: { id: view.did, name: view.label },
        key: mine ? { id: `${mine.by}~${mine.key}`, pk: mine.body.pk, at: mine.at, pending: mine.pending } : null,
        results: results
          .filter((r) => r.body.to === me && may.has(r.by))
          .sort((a, b) => a.at - b.at)
          .map((r) => ({ id: resultId(r), by: r.by, at: r.at, ct: r.body.ct, received: got.has(resultId(r)) })),
      };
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

  const me = (): string => {
    const id = ctx.city.now().me;
    if (id === undefined) throw new Error("no identity on this device");
    return id;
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
    // The upgrade from V0.2 has not said who the person was there yet: the view looks on this origin itself.
    former: () => undefined,
    key: () => read?.key ?? null,
    async publish(pk) {
      me();
      const at = ctx.clock.now();
      await Keys.put(ctx.store, { key: KEY_AT, to: ctx.city.now().did, body: { pk }, at });
      await load();
      const key = read?.key;
      if (!key || key.pk !== pk) throw new Error("the key was not kept");
      return key;
    },
    results: () => read?.results ?? [],
    async receipt(result) {
      me();
      if (read?.results.find((r) => r.id === result)?.received) return;
      const at = ctx.clock.now();
      await Receipts.put(ctx.store, { key: newKey(at, result), to: ctx.city.now().did, body: { result }, at });
      await load();
    },
    detach: (type) => Promise.reject(new Error(`pol signs records only; a detached ${type} statement for V0.2's lab backend is not made`)),
    load: reload,
    watch(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
