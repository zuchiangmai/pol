import { type Account, accountOf, b64u, requestPayload, unb64u } from "@pol/health-kit/account";
import type { BoxApi } from "./os-types.ts";

export interface Scratch {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<unknown>;
}

export interface HealthAccount {
  get(make?: boolean): Promise<Account | null>;
  amk(): Promise<Uint8Array | null>;
  adopt(amk: Uint8Array): Promise<void>;
  detach(type: string, body: Record<string, unknown>): Promise<{ jws: string }>;
}

const K_AMK = "amk";

export function createAccount(o: {
  scratch: Scratch;
  box: Pick<BoxApi, "seal" | "open">;
  random?: (n: number) => Uint8Array;
  now?: () => number;
  changed?: () => void;
}): HealthAccount {
  const random = o.random ?? ((n) => crypto.getRandomValues(new Uint8Array(n)));
  const now = o.now ?? Date.now;
  let held: { sealed: string; amk: Uint8Array; account: Account } | null = null;
  let making: Promise<Account> | null = null;

  const read = async (): Promise<{ amk: Uint8Array; account: Account } | null> => {
    const sealed = await o.scratch.get(K_AMK);
    if (typeof sealed !== "string") return null;
    if (held?.sealed === sealed) return held;
    const v = (await o.box.open(sealed)) as { amk?: unknown } | null;
    const amk = typeof v?.amk === "string" ? unb64u(v.amk) : null;
    if (amk?.length !== 32) throw new Error("amk");
    held = { sealed, amk, account: accountOf(amk) };
    return held;
  };
  const keep = async (amk: Uint8Array): Promise<Account> => {
    const sealed = await o.box.seal({ amk: b64u(amk) });
    await o.scratch.set(K_AMK, sealed);
    held = { sealed, amk, account: accountOf(amk) };
    o.changed?.();
    return held.account;
  };
  const get = async (make = false): Promise<Account | null> => {
    const cur = await read();
    if (cur || !make) return cur?.account ?? null;
    making ??= (async () => (await read())?.account ?? keep(random(32)))().finally(() => {
      making = null;
    });
    return making;
  };

  return {
    get,
    amk: async () => (await read())?.amk ?? null,
    adopt: async (amk) => void (await keep(amk)),
    async detach(type, body) {
      const a = await get(true);
      if (!a) throw new Error("no account");
      const { aud, ...rest } = body;
      return { jws: a.sign(type.replace("/", "-"), requestPayload(rest, String(aud ?? ""), now(), random(16))) };
    },
  };
}

export function partitioned(scratch: Scratch, partition: string): Scratch {
  return {
    get: (k) => scratch.get(`${partition}:${k}`),
    set: (k, v) => scratch.set(`${partition}:${k}`, v),
  };
}
