// V0.2's key store (lib/health/store/keys.ts) on pol. The X25519 key is made
// and kept as V0.2 kept it: on the first press of 身份码, sealed with the box
// under scratch "x25519", so a key V0.2 made on this device is the same key
// here. What changes is where the public key goes: V0.2 signed a health/key
// statement and posted it to its lab backend (/h/1/key); in pol it goes
// nowhere but the code the person shows. The code is V0.2's
// SBH1:<UID>:<PK> (proto/qr.ts), with UID the SHA-256 of the person's DID
// (market/health-desk reads it so). The public key is never put in a record.
// Requests to the lab service go through net.ts, which has none yet.

import type { HealthOs } from "./lib/health/os.ts";
import { encodeIdentity } from "./lib/health/proto/qr.ts";
import type { Failure, Result } from "./lib/health/proto/request.ts";
import type { KeyStore } from "./lib/health/store/keys.ts";
import { labPost, NoService } from "./lib/net.ts";
import { b64url } from "./lib/v02/did.js";
import { unb64url } from "./lib/v02/sign.js";

const K_SEALED = "x25519";
const K_REGISTERED = "registered";
const kCursor = (pk: string) => `cursor:${pk}`;
const kDrops = (pk: string) => `drops:${pk}`;

const curve = async () => (await import("@noble/curves/ed25519.js")).x25519;

/** The UID in a person's code: SHA-256 over the UTF-8 bytes of their DID, 64 lower-case hex digits (the code writes them upper-case). */
export async function uidOf(did: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(did)));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

interface Pair {
  sk: Uint8Array;
  pk: Uint8Array;
}

export function polKeyStore(os: Pick<HealthOs, "me" | "box" | "scratch">): KeyStore {
  const load = async (): Promise<Pair | null> => {
    const sealed = await os.scratch.get(K_SEALED);
    if (typeof sealed !== "string") return null;
    const v = (await os.box.open(sealed)) as { sk: string; pk: string };
    return { sk: unb64url(v.sk), pk: unb64url(v.pk) };
  };
  const generate = async (): Promise<Pair> => {
    const x25519 = await curve();
    const sk = x25519.utils.randomSecretKey();
    const pk = x25519.getPublicKey(sk);
    await os.scratch.set(K_SEALED, await os.box.seal({ sk: b64url(sk), pk: b64url(pk) }));
    return { sk, pk };
  };

  const registerOnce = async (): Promise<{ ok: true; pk: string } | Failure> => {
    const pair = (await load()) ?? (await generate());
    const pk: string = b64url(pair.pk);
    await os.scratch.set(K_REGISTERED, pk);
    return { ok: true, pk };
  };
  // One at a time, as in V0.2: two first presses would otherwise make two keys, and the code shown would not match the one kept.
  let inflight: Promise<{ ok: true; pk: string } | Failure> | null = null;
  const register = (): Promise<{ ok: true; pk: string } | Failure> => {
    inflight ??= registerOnce().finally(() => {
      inflight = null;
    });
    return inflight;
  };

  const store: KeyStore = {
    async registeredPk() {
      const pair = await load();
      if (!pair) return null;
      return b64url(pair.pk);
    },
    async secret() {
      return (await load())?.sk ?? null;
    },
    register,
    async identityCode() {
      const r = await register();
      if (!r.ok) return r;
      const me = os.me().id;
      if (!me) return { ok: false, code: "denied" };
      return { ok: true, pk: r.pk, text: encodeIdentity(await uidOf(me), unb64url(r.pk)) };
    },
    async post<T = Record<string, unknown>>(path: string, type: string, body: Record<string, unknown>): Promise<Result<T>> {
      try {
        return await labPost(path, type, body);
      } catch (e) {
        if (e instanceof NoService) console.warn(e.message);
        return { ok: false, code: "network" };
      }
    },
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
