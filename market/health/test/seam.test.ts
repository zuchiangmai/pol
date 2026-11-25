// What V0.2's kernel gave health, made in pol from the app's api: the box
// over the health space's secret, the scratch in the health space, a database
// key for a database made under V0.3, and a V0.2 database found on this origin
// and opened with what V0.2 left here. Every value is invented.

import { signerOf } from "@pol/health-kit/account";
import { describe, expect, it } from "vitest";
import { accountKeyStore } from "../src/client/account-keys.ts";
import { createDbClient, type WorkerLike } from "../src/client/db/client.ts";
import { createAccount, partitioned } from "../src/client/lib/account.ts";
import { boxOf } from "../src/client/lib/box.ts";
import { decodeIdentity } from "../src/client/lib/health/proto/qr.ts";
import { spaceScratch } from "../src/client/scratch.ts";
import type { HealthModel } from "../src/model.ts";

const ME = "did:zu:test-person";
const FORMER_ID = "ab".repeat(32);
const OTHER_ID = "cd".repeat(32);
/** A database key nobody uses: a0 a1 … af twice. */
const K = "a0a1a2a3a4a5a6a7a8a9aaabacadaeafa0a1a2a3a4a5a6a7a8a9aaabacadaeaf";
// Sealed by V0.2's own lib/box.js (sibian-os) with the key it derives for "app:health":
/** …from a version 2 keyring entry whose root is 32 bytes of 5. */
const SEALED_V2 =
  "dHNh9Xkh3SmXPaBP.wAWTD-eL8UbfHN9z6C2uVcksKPtSHsM_Vvfo7RJvjaxzR_wGib7OpEg3Y_QUrVLvwoLOXIyNdYQl3V2TE45EgyVQPx5SjzNG_-uLU8MoeOtUeY7jwzpudQ";
/** …from a version 1 entry whose recovery seed is 32 bytes of 6 (keyroot.js rootOf gives the root below). */
const SEALED_V1 =
  "1ShIWQofvS3MkXoc.LX-LoR5Tbx7nfRw1XPPhJtpwwPwy2oofDXgh97VDL5wIAYkN7rZe63v7UpH3CBSwGGqzqNOVUU3AbmG_9iAD7d0AugwdLlm9iveu7FpU2ZRQqYcmYePWbQ";
const ROOT_V1 = "84f828d89213be51bb64df02482d247dddddfa31d6c6ab9754f531d61489cf2b";
/** A profile V0.2 sealed under the version 2 entry: { birth: "1900-01" }. */
const PROFILE_V2 = "SRN-wi63SPzHIi5J.0AyLX1hTPksr9f74jPs_GP3Fy5LpmNSjhVUczRsaIiNlS2k";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

/** The app's model as far as the page's wiring uses it, kept in memory. */
function standInApi() {
  const kept = new Map<string, string>();
  let secretMade = 0;
  let secret: Uint8Array | undefined;
  const took: string[] = [];
  const api: HealthModel = {
    sources: {},
    secret: async () => {
      if (!secret) {
        secretMade++;
        secret = crypto.getRandomValues(new Uint8Array(32));
      }
      return secret.slice();
    },
    scratch: {
      get: async (k) => kept.get(k),
      set: async (k, json) => {
        if (json === undefined) kept.delete(k);
        else kept.set(k, json);
      },
    },
  };
  return { api, kept, took, made: () => secretMade };
}

/** A database worker that answers ready at once, and says what it was opened with. */
function fakeWorker(inits: { uid: string; hexkey: string }[]): () => WorkerLike {
  return () => {
    const w: WorkerLike = {
      onmessage: null,
      onerror: null,
      terminate() {},
      postMessage(m) {
        const init = (m as { init?: { uid: string; hexkey: string } }).init;
        if (!init) return;
        inits.push(init);
        queueMicrotask(() => w.onmessage?.({ data: { evt: "ready" } }));
      },
    };
    return w;
  };
}

describe("the box over the health space's secret", () => {
  it("seals and opens values and files, and asks the app for the secret once", async () => {
    const { api, made } = standInApi();
    const box = boxOf(api.secret);
    const sealed = await box.seal({ note: "an invented value" });
    expect(sealed).toMatch(/^[\w-]{16}\.[\w-]+$/);
    expect(await box.open(sealed)).toEqual({ note: "an invented value" });
    const bytes = new TextEncoder().encode("not a real file");
    const file = await box.sealFile(bytes);
    // Sealed by content: the same bytes seal the same way.
    expect(hex(await box.sealFile(bytes))).toBe(hex(file));
    expect(new TextDecoder().decode(await box.openFile(file))).toBe("not a real file");
    expect(made()).toBe(1);
  });

  it("opens what V0.2 sealed when given V0.2's seed, so the bytes are V0.2's", async () => {
    const box = boxOf(async () => new Uint8Array(32).fill(5));
    expect(await box.open(SEALED_V2)).toEqual({ k: K });
    await expect(boxOf(async () => new Uint8Array(32).fill(4)).open(SEALED_V2)).rejects.toThrow();
  });
});

describe("the scratch in the health space", () => {
  it("keeps V0.2's values as JSON under V0.2's names", async () => {
    const { api, kept } = standInApi();
    const scratch = spaceScratch(api.scratch);
    await scratch.set("cursor:pk", 12);
    await scratch.set("seca-pdf:dev|1", { url: "/x", until: 2 });
    expect(await scratch.get("cursor:pk")).toBe(12);
    expect(await scratch.get("seca-pdf:dev|1")).toEqual({ url: "/x", until: 2 });
    expect(kept.get("cursor:pk")).toBe("12");
    await scratch.set("cursor:pk", undefined);
    expect(kept.has("cursor:pk")).toBe(false);
  });
});

describe("a database made under V0.3", () => {
  it("goes by the person's DID, and its key is made once and sealed with the health space's secret", async () => {
    const { api, kept } = standInApi();
    const scratch = spaceScratch(api.scratch);
    const box = boxOf(api.secret);
    const inits: { uid: string; hexkey: string }[] = [];
    const os = { me: () => ({ id: ME, name: "" }), scratch, box };
    const db = createDbClient({ os, spawn: fakeWorker(inits), storage: {}, hold: () => () => {} });
    expect(await db.open()).toEqual({ state: "ready", first: true });
    const [first] = inits;
    expect(first?.uid).toBe(ME);
    expect(first?.hexkey).toMatch(/^[0-9a-f]{64}$/);
    // Only the sealed key is kept, never the key itself.
    const stored = kept.get("dbkey") ?? "";
    expect(stored).not.toContain(first?.hexkey ?? "?");
    expect(await box.open(JSON.parse(stored))).toEqual({ k: first?.hexkey });
    db.close();

    // Opened again: the same key, and no longer the first time.
    const db2 = createDbClient({ os, spawn: fakeWorker(inits), storage: {}, hold: () => () => {} });
    expect(await db2.open()).toEqual({ state: "ready", first: false });
    expect(inits[1]).toEqual(first);
  });
});

/** The health backend as the key store sees it: each request is noted; a POST answers `answer`. */
function backend(
  answer: (path: string, sent: Record<string, unknown>) => { status: number; body: unknown } = () => ({ status: 200, body: {} }),
) {
  const sent: { path: string; body: Record<string, unknown> }[] = [];
  return {
    sent,
    net: {
      base: "https://backend.test",
      aud: "backend.test",
      fetch: (async (url: string, init?: RequestInit) => {
        const path = url.slice("https://backend.test".length);
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        sent.push({ path, body });
        const a = answer(path, body);
        return new Response(JSON.stringify(a.body), { status: a.status });
      }) as unknown as typeof fetch,
    },
  };
}

/** Health's account over the stand-in api, as deps.ts makes it: one partition per pol identity. */
function accountOn(api: ReturnType<typeof standInApi>["api"]) {
  const scratch = partitioned(spaceScratch(api.scratch), `p:${ME}`);
  const account = createAccount({ scratch, box: boxOf(api.secret) });
  return { account, os: { scratch, detach: account.detach } };
}

describe("the key for results", () => {
  it("is made on the first press from the health account, registered with the backend in a JWS of the account, kept sealed; the code is SBH1 with the account id", async () => {
    const { api, kept } = standInApi();
    const { account, os } = accountOn(api);
    const server = backend();
    const keys = accountKeyStore(os, account, server.net);
    expect(await keys.registeredPk()).toBeNull();
    const [a, b] = await Promise.all([keys.identityCode(), keys.identityCode()]);
    expect(a).toEqual(b);
    if (!a.ok) throw new Error("no code");
    const uid = (await account.get(false))?.id as string;
    expect(uid).toMatch(/^[0-9a-f]{64}$/);
    expect(a.text).toMatch(/^SBH1:[0-9A-F]{64}:[A-Z2-7]{52}$/);
    expect(a.text.slice(5, 69)).toBe(uid.toUpperCase());
    const decoded = decodeIdentity(a.text);
    expect(decoded?.uid).toBe(uid);
    expect(Buffer.from(decoded?.pk ?? []).toString("base64url")).toBe(a.pk);
    expect(await keys.registeredPk()).toBe(a.pk);
    expect((await keys.secret())?.length).toBe(32);
    // The AMK is kept sealed with the health box, under this identity's partition; nothing else of the account is kept.
    expect([...kept.keys()].filter((k) => k.endsWith(":amk"))).toEqual([`p:${ME}:amk`]);
    expect(String(kept.get(`p:${ME}:amk`))).not.toContain('"amk"');
    expect(await keys.register()).toEqual({ ok: true, pk: a.pk });
    // Registered with the backend as a JWS of typ health-key, signed by the account, carrying the key and the audience.
    expect(server.sent[0]?.path).toBe("/h/1/key");
    const jws = String(server.sent[0]?.body.jws);
    expect(signerOf(jws)).toBe(uid);
    const [h, p] = jws.split(".") as [string, string];
    expect(JSON.parse(Buffer.from(h, "base64url").toString()).typ).toBe("health-key");
    expect(JSON.parse(Buffer.from(p, "base64url").toString())).toMatchObject({ pk: a.pk, aud: "backend.test" });
  });

  it("is not shown when the backend refuses it; a signed request that gets auth is not sent again (registering mends nothing: the key is the account)", async () => {
    const { api } = standInApi();
    const { account, os } = accountOn(api);
    const refusing = backend(() => ({ status: 403, body: { err: "auth" } }));
    expect(await accountKeyStore(os, account, refusing.net).identityCode()).toEqual({ ok: false, code: "auth", status: 403 });
    let first = true;
    const b = backend((path) => {
      if (path === "/h/1/self" && first) {
        first = false;
        return { status: 403, body: { err: "auth" } };
      }
      return { status: 200, body: path === "/h/1/self" ? { code: "123456" } : {} };
    });
    const keys = accountKeyStore(os, account, b.net);
    expect(await keys.post("/h/1/self", "health/self", { device: "d1" })).toMatchObject({ ok: false, code: "auth" });
    expect(b.sent.map((x) => x.path)).toEqual(["/h/1/self"]);
  });
});

describe("closing the database", () => {
  it("answers what was asked before the close, then closes", async () => {
    const { loopback } = await import("./loopback.ts");
    const os = {
      me: () => ({ id: ME, name: "" }),
      ...(() => {
        const { api } = standInApi();
        return { scratch: spaceScratch(api.scratch), box: boxOf(api.secret) };
      })(),
    };
    const db = createDbClient({ os, spawn: () => loopback().w, storage: {}, hold: () => () => {} });
    expect((await db.open()).state).toBe("ready");
    const asked = db.rpc.counts();
    const closed = db.close();
    await expect(asked).resolves.toBeTruthy();
    await closed;
    await expect(db.rpc.counts()).rejects.toMatchObject({ code: "closed" });
  });
});

describe("why the database didn't open", () => {
  it("keeps what the worker said, so the page can show it", async () => {
    const { loopback } = await import("./loopback.ts");
    const { api } = standInApi();
    const os = { me: () => ({ id: ME, name: "" }), scratch: spaceScratch(api.scratch), box: boxOf(api.secret) };
    const db = createDbClient({
      os,
      spawn: () => loopback({ fail: { evt: "fail", code: "damaged", detail: "*** in database main ***" } }).w,
      storage: {},
      hold: () => () => {},
    });
    expect(await db.open()).toEqual({ state: "fail", code: "damaged", detail: "*** in database main ***" });
  });
});

describe("the database key on first use", () => {
  /** One Web Lock manager for the tabs of an origin: one holder per name at a time, the rest wait in turn */
  function oneLockManager() {
    const tails = new Map<string, Promise<unknown>>();
    return {
      request<T>(name: string, fn: () => Promise<T>): Promise<T> {
        const run = (tails.get(name) ?? Promise.resolve()).then(fn, fn);
        tails.set(
          name,
          run.catch(() => {}),
        );
        return run;
      },
    };
  }

  it("is made once when two tabs open at the same moment: both get the same key", async () => {
    const { getDbKey } = await import("../src/client/db/key.ts");
    const { api } = standInApi();
    /* the scratch is slow, as IndexedDB is: both tabs read before either writes */
    const slow = {
      get: async (k: string) => {
        await new Promise((r) => setTimeout(r, 5));
        return api.scratch.get(k);
      },
      set: async (k: string, v: string | undefined) => {
        await new Promise((r) => setTimeout(r, 5));
        return api.scratch.set(k, v);
      },
    };
    const os = { scratch: spaceScratch(slow), box: boxOf(api.secret) };
    const locks = oneLockManager();
    const [a, b] = await Promise.all([getDbKey(os, locks), getDbKey(os, locks)]);
    expect(a).toBe(b);
    expect(await getDbKey(os, locks)).toBe(a);
  });
});
