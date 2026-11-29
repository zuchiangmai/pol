import type { HealthAccount } from "./lib/account.ts";
import type { HealthOs } from "./lib/health/os.ts";
import { encodeIdentity } from "./lib/health/proto/qr.ts";
import { type Failure, type Net, post, send } from "./lib/health/proto/request.ts";
import type { KeyStore } from "./lib/health/store/keys.ts";
import { b64url, unb64url } from "./lib/sig.ts";

const K_REGISTERED = "registered";
const kCursor = (pk: string) => `cursor:${pk}`;
const kDrops = (pk: string) => `drops:${pk}`;

const curve = async () => (await import("@noble/curves/ed25519.js")).x25519;

interface Pair {
  sk: Uint8Array;
  pk: Uint8Array;
}

/** `os.scratch` is the partition's (account.ts partitioned): what is kept here belongs to this account. */
export function accountKeyStore(os: Pick<HealthOs, "scratch" | "detach">, account: HealthAccount, net: Net): KeyStore {
  const pair = async (make: boolean): Promise<Pair | null> => {
    const a = await account.get(make);
    if (!a) return null;
    return { sk: a.inboxSecret, pk: (await curve()).getPublicKey(a.inboxSecret) };
  };

  const registerOnce = async (): Promise<{ ok: true; pk: string } | Failure> => {
    const p = await pair(true);
    if (!p) return { ok: false, code: "denied" };
    const pk: string = b64url(p.pk);
    const r = await send<Record<string, unknown>>(os, net, "/h/1/key", "health/key", { pk });
    if (!r.ok) return r;
    if (Object.keys(r.body).length) return { ok: false, code: "server" };
    await os.scratch.set(K_REGISTERED, pk);
    return { ok: true, pk };
  };
  let inflight: Promise<{ ok: true; pk: string } | Failure> | null = null;
  const register = (): Promise<{ ok: true; pk: string } | Failure> => {
    inflight ??= registerOnce().finally(() => {
      inflight = null;
    });
    return inflight;
  };

  const store: KeyStore = {
    async registeredPk() {
      const p = await pair(false);
      if (!p) return null;
      const pk = b64url(p.pk);
      return (await os.scratch.get(K_REGISTERED)) === pk ? pk : null;
    },
    async secret() {
      return (await pair(false))?.sk ?? null;
    },
    register,
    async identityCode() {
      const r = await register();
      if (!r.ok) return r;
      const a = await account.get(false);
      if (!a) return { ok: false, code: "denied" };
      return { ok: true, pk: r.pk, text: encodeIdentity(a.id, unb64url(r.pk)) };
    },
    post: (path, type, body, opts = {}) => post(os, net, path, type, body, { retryOn: [], ...opts, reregister: register }),
    async cursor(pk) {
      const v = await os.scratch.get(kCursor(pk));
      return typeof v === "number" ? v : null;
    },
    setCursor: async (pk, seq) => void (await os.scratch.set(kCursor(pk), seq)),
    resetCursor: async (pk) => void (await os.scratch.set(kCursor(pk), undefined)),
    async drops(pk) {
      const v = await os.scratch.get(kDrops(pk));
      return typeof v === "number" ? v : 0;
    },
    addDrop: async (pk) => void (await os.scratch.set(kDrops(pk), (await store.drops(pk)) + 1)),
  };
  return store;
}
