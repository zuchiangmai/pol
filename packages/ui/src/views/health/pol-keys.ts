// V0.2's key store (lib/health/store/keys.ts) on pol. The X25519 key is made
// and kept as V0.2 kept it: on the first press of 身份码, sealed with the box
// under scratch "x25519". It is registered with the health backend as V0.2 did
// (POST /h/1/key, protocol 3.1), in an envelope signed as the person
// (api.detach), and only then shown in the person's code, V0.2's
// SBH1:<UID>:<PK> (proto/qr.ts), with UID the SHA-256 of the person's DID: the
// backend gives the key to that same UID, and results sealed to it come back
// through its inbox (lib/health/inbox.ts). Signed requests (self-service, seca)
// go out the same way (proto/request.ts post), registering again on `auth`.

import type { HealthOs } from "./lib/health/os.ts";
import { encodeIdentity } from "./lib/health/proto/qr.ts";
import { type Failure, type Net, post, send } from "./lib/health/proto/request.ts";
import type { KeyStore } from "./lib/health/store/keys.ts";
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

export function polKeyStore(os: Pick<HealthOs, "me" | "box" | "scratch" | "detach">, net: Net): KeyStore {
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
    const r = await send<Record<string, unknown>>(os, net, "/h/1/key", "health/key", { pk });
    if (!r.ok) return r;
    if (Object.keys(r.body).length) return { ok: false, code: "server" };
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
      const pk = b64url(pair.pk);
      return (await os.scratch.get(K_REGISTERED)) === pk ? pk : null;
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
    /* auth is not mended by registering again (the backend asks the directory for the signing key each time): no retry on it */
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
