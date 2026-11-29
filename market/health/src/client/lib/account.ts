import { type Account, accountOf, b64u, requestPayload, unb64u } from "@pol/health-kit/account";
import type { BoxApi } from "./os-types.ts";

export interface Scratch {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<unknown>;
}

export interface HealthAccount {
  /** The account, made now when there is none and `make` is true; null when there is none. */
  get(make?: boolean): Promise<Account | null>;
  /** The AMK itself, to hand to the person's other device (link.ts); null when there is no account. */
  amk(): Promise<Uint8Array | null>;
  /** Keeps `amk` as this device's account from now on (a link from another device). */
  adopt(amk: Uint8Array): Promise<void>;
  /** A signed request (protocol 0.1): `type` health/key, health/self… is the JWS typ health-key, health-self… */
  detach(type: string, body: Record<string, unknown>): Promise<{ jws: string }>;
}

const K_AMK = "amk";

export function createAccount(o: {
  scratch: Scratch;
  box: Pick<BoxApi, "seal" | "open">;
  random?: (n: number) => Uint8Array;
  now?: () => number;
}): HealthAccount {
  const random = o.random ?? ((n) => crypto.getRandomValues(new Uint8Array(n)));
  const now = o.now ?? Date.now;
  let held: Account | null = null;
  let making: Promise<Account | null> | null = null;

  const read = async (): Promise<Uint8Array | null> => {
    const sealed = await o.scratch.get(K_AMK);
    if (typeof sealed !== "string") return null;
    const v = (await o.box.open(sealed)) as { amk?: unknown } | null;
    const amk = typeof v?.amk === "string" ? unb64u(v.amk) : null;
    if (amk?.length !== 32) throw new Error("amk");
    return amk;
  };
  const keep = async (amk: Uint8Array): Promise<void> => {
    await o.scratch.set(K_AMK, await o.box.seal({ amk: b64u(amk) }));
    held = accountOf(amk);
  };

  const get = async (make = false): Promise<Account | null> => {
    if (held) return held;
    making ??= (async () => {
      const amk = await read();
      if (amk) {
        held = accountOf(amk);
        return held;
      }
      if (!make) return null;
      await keep(random(32));
      return held;
    })().finally(() => {
      making = null;
    });
    const a = await making;
    return a ?? (make ? get(true) : null);
  };

  return {
    get,
    amk: read,
    adopt: keep,
    async detach(type, body) {
      const a = await get(true);
      if (!a) throw new Error("no account");
      const { aud, ...rest } = body;
      return { jws: a.sign(type.replace("/", "-"), requestPayload(rest, String(aud ?? ""), now(), random(16))) };
    },
  };
}

/** The scratch of one partition: every key under `<partition>:`. */
export function partitioned(scratch: Scratch, partition: string): Scratch {
  return {
    get: (k) => scratch.get(`${partition}:${k}`),
    set: (k, v) => scratch.set(`${partition}:${k}`, v),
  };
}
