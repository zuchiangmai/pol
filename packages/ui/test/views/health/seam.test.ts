// What V0.2's kernel gave health, made in pol from the app's api: the box
// over the health space's secret, the scratch in the health space, a database
// key for a database made under V0.3, and a V0.2 database found on this origin
// and opened with what V0.2 left here. Every value is invented.

import type { HealthApi } from "@pol/app-kit/views/health";
import { describe, expect, it } from "vitest";
import { createDbClient, type WorkerLike } from "../../../src/views/health/db/client.ts";
import { dbOwner } from "../../../src/views/health/deps.ts";
import { boxKey, boxOf, either, seal } from "../../../src/views/health/lib/box.ts";
import { FormerError, type FormerKey, type FormerSource, openExisting, rootOf } from "../../../src/views/health/lib/former.ts";
import { decodeIdentity } from "../../../src/views/health/lib/health/proto/qr.ts";
import { polKeyStore, uidOf } from "../../../src/views/health/pol-keys.ts";
import { spaceScratch } from "../../../src/views/health/scratch.ts";

const ME = "did:zu:test-person";
const FORMER_ID = "ab".repeat(32);
const OTHER_ID = "cd".repeat(32);
/** A database key nobody uses: a0 a1 … af twice. */
const K = "a0a1a2a3a4a5a6a7a8a9aaabacadaeafa0a1a2a3a4a5a6a7a8a9aaabacadaeaf";
// Sealed by V0.2's own lib/box.js (sibian-os) with the key it derives for "app:health":
/** …from a version 2 keyring entry whose root is 32 bytes of 5. */
const SEALED_V2 = "dHNh9Xkh3SmXPaBP.wAWTD-eL8UbfHN9z6C2uVcksKPtSHsM_Vvfo7RJvjaxzR_wGib7OpEg3Y_QUrVLvwoLOXIyNdYQl3V2TE45EgyVQPx5SjzNG_-uLU8MoeOtUeY7jwzpudQ";
/** …from a version 1 entry whose recovery seed is 32 bytes of 6 (keyroot.js rootOf gives the root below). */
const SEALED_V1 = "1ShIWQofvS3MkXoc.LX-LoR5Tbx7nfRw1XPPhJtpwwPwy2oofDXgh97VDL5wIAYkN7rZe63v7UpH3CBSwGGqzqNOVUU3AbmG_9iAD7d0AugwdLlm9iveu7FpU2ZRQqYcmYePWbQ";
const ROOT_V1 = "84f828d89213be51bb64df02482d247dddddfa31d6c6ab9754f531d61489cf2b";
/** A profile V0.2 sealed under the version 2 entry: { birth: "1900-01" }. */
const PROFILE_V2 = "SRN-wi63SPzHIi5J.0AyLX1hTPksr9f74jPs_GP3Fy5LpmNSjhVUczRsaIiNlS2k";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

/** The app's api as far as the view's wiring uses it, kept in memory. */
function standInApi(me: string | undefined = ME) {
  const kept = new Map<string, string>();
  let secretMade = 0;
  let secret: Uint8Array | undefined;
  const took: string[] = [];
  const api: HealthApi = {
    me,
    city: () => ({ id: "did:zu:city", name: "测试城" }),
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
    former: async () => undefined,
    results: () => [],
    took: async (id) => void took.push(id),
    detach: (type) => Promise.reject(new Error(`no ${type}`)),
    load: () => {},
    watch: () => () => {},
  };
  return { api, kept, took, made: () => secretMade };
}

function memorySource(keys: FormerKey[], scratch: Record<string, Record<string, unknown>>, current: string | null = null): FormerSource & { reads: string[] } {
  const reads: string[] = [];
  return {
    reads,
    keys: async () => keys,
    current: async () => current,
    scratch: async (id, k) => {
      reads.push(`${id.slice(0, 4)}:${k}`);
      return scratch[id]?.[k];
    },
  };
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

  it("over V0.2's scratch: reads through, writes here, and a removal hides V0.2's value", async () => {
    const { api, kept } = standInApi();
    const former: Record<string, unknown> = { profile: "sealed-by-v02", opened: 5 };
    const scratch = spaceScratch(api.scratch).over(async (k) => former[k]);
    expect(await scratch.get("profile")).toBe("sealed-by-v02");
    await scratch.set("profile", "sealed-by-v03");
    expect(await scratch.get("profile")).toBe("sealed-by-v03");
    expect(former.profile).toBe("sealed-by-v02");
    await scratch.set("opened", undefined);
    expect(await scratch.get("opened")).toBeUndefined();
    expect(kept.get("opened")).toBe("null");
  });
});

describe("a database made under V0.3", () => {
  it("goes by the person's DID, and its key is made once and sealed with the health space's secret", async () => {
    const { api, kept } = standInApi();
    const scratch = spaceScratch(api.scratch);
    const box = boxOf(api.secret);
    const inits: { uid: string; hexkey: string }[] = [];
    const owner = await dbOwner(ME, "", scratch, box, false, undefined);
    expect(owner.uid).toBe(ME);
    const db = createDbClient({ os: owner.os, spawn: fakeWorker(inits), storage: {}, hold: () => () => {} });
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
    const again = await dbOwner(ME, "", scratch, box, true, undefined);
    const db2 = createDbClient({ os: again.os, spawn: fakeWorker(inits), storage: {}, hold: () => () => {} });
    expect(await db2.open()).toEqual({ state: "ready", first: false });
    expect(inits[1]).toEqual(first);
  });
});

describe("a database V0.2 made on this origin", () => {
  it("V0.2's root comes from a version 2 entry as kept, and from a version 1 recovery key", async () => {
    expect(hex(await rootOf({ id: FORMER_ID, v: 2, root: new Uint8Array(32).fill(5) }))).toBe("05".repeat(32));
    expect(hex(await rootOf({ id: FORMER_ID, privateKey: { type: "seed", seed: new Uint8Array(32).fill(6) } }))).toBe(ROOT_V1);
    const pkcs8 = Uint8Array.from([
      0x30,
      0x2e,
      0x02,
      0x01,
      0x00,
      0x30,
      0x05,
      0x06,
      0x03,
      0x2b,
      0x65,
      0x70,
      0x04,
      0x22,
      0x04,
      0x20,
      ...new Uint8Array(32).fill(6),
    ]);
    const privateKey = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, true, ["sign"]);
    expect(hex(await rootOf({ id: FORMER_ID, privateKey }))).toBe(ROOT_V1);
    await expect(rootOf({ id: FORMER_ID, v: 2 })).rejects.toThrow(FormerError);
  });

  it("is found by the one identity whose scratch holds a database key, and opens with V0.2's box", async () => {
    const source = memorySource(
      [
        { id: OTHER_ID, v: 2, root: new Uint8Array(32).fill(9) },
        { id: FORMER_ID, v: 2, root: new Uint8Array(32).fill(5) },
      ],
      { [FORMER_ID]: { dbkey: SEALED_V2, profile: PROFILE_V2 } },
    );
    const former = await openExisting(source);
    expect(former?.id).toBe(FORMER_ID);
    expect(await former?.box.open(SEALED_V2)).toEqual({ k: K });
    await expect(former?.box.seal({})).rejects.toThrow(FormerError);

    // Wired as deps.ts wires it: the database goes by V0.2's id and opens with V0.2's key; V0.2's profile still opens.
    const { api, kept } = standInApi();
    if (!former) throw new Error("no former");
    const box = either(boxOf(api.secret), former.box);
    const scratch = spaceScratch(api.scratch).over(former.scratch);
    const owner = await dbOwner(ME, "", scratch, box, false, former);
    expect(owner.uid).toBe(FORMER_ID);
    const inits: { uid: string; hexkey: string }[] = [];
    const db = createDbClient({ os: owner.os, spawn: fakeWorker(inits), storage: {}, hold: () => () => {} });
    expect((await db.open()).state).toBe("ready");
    expect(inits).toEqual([{ uid: FORMER_ID, hexkey: K }]);
    expect(await box.open(await scratch.get("profile"))).toEqual({ birth: "1900-01" });
    // The key was not copied into the health space; only that the database was opened.
    expect([...kept.keys()]).toEqual(["opened"]);
  });

  it("opens a version 1 identity's database", async () => {
    const source = memorySource([{ id: FORMER_ID, privateKey: { type: "seed", seed: new Uint8Array(32).fill(6) } }], { [FORMER_ID]: { dbkey: SEALED_V1 } });
    const former = await openExisting(source);
    expect(await former?.box.open(SEALED_V1)).toEqual({ k: K });
  });

  it("takes the identity the upgrade names, or the one V0.2 had in use, and will not guess among several", async () => {
    const keys = [
      { id: OTHER_ID, v: 2, root: new Uint8Array(32).fill(5) },
      { id: FORMER_ID, v: 2, root: new Uint8Array(32).fill(5) },
    ];
    const both = { [OTHER_ID]: { dbkey: SEALED_V2 }, [FORMER_ID]: { dbkey: SEALED_V2 } };
    expect((await openExisting(memorySource(keys, both), FORMER_ID))?.id).toBe(FORMER_ID);
    expect((await openExisting(memorySource(keys, both, OTHER_ID)))?.id).toBe(OTHER_ID);
    await expect(openExisting(memorySource(keys, both))).rejects.toThrow(FormerError);
  });

  it("is none when V0.2 left no database key, and fails clearly when its key will not open", async () => {
    expect(await openExisting(memorySource([{ id: FORMER_ID, v: 2, root: new Uint8Array(32).fill(5) }], {}))).toBeUndefined();
    const wrong = memorySource([{ id: FORMER_ID, v: 2, root: new Uint8Array(32).fill(7) }], { [FORMER_ID]: { dbkey: SEALED_V2 } });
    await expect(openExisting(wrong)).rejects.toThrow("does not open with V0.2's identity");
  });

  it("whose key cannot be opened leaves the database shut, with no new one made in its place", async () => {
    const { api, kept } = standInApi();
    const scratch = spaceScratch(api.scratch);
    const owner = await dbOwner(ME, "", scratch, boxOf(api.secret), false, new FormerError("several"));
    const inits: { uid: string; hexkey: string }[] = [];
    const db = createDbClient({ os: owner.os, spawn: fakeWorker(inits), storage: {}, hold: () => () => {} });
    expect(await db.open()).toEqual({ state: "fail", code: "key" });
    expect(inits).toEqual([]);
    expect(kept.has("dbkey")).toBe(false);
  });

  it("a V0.2 seal under another key is not taken for V0.3's", async () => {
    const mine = await boxKey(new Uint8Array(32).fill(1));
    const sealed = await seal(mine, { k: K });
    await expect(boxOf(async () => new Uint8Array(32).fill(5)).open(sealed)).rejects.toThrow();
  });
});

describe("the key for results", () => {
  it("is made on the first press and kept sealed; the code is V0.2's SBH1 with the SHA-256 of the DID", async () => {
    const { api, kept } = standInApi();
    const os = { me: () => ({ id: ME, name: "" }), box: boxOf(api.secret), scratch: spaceScratch(api.scratch) };
    const keys = polKeyStore(os);
    expect(await keys.registeredPk()).toBeNull();
    const [a, b] = await Promise.all([keys.identityCode(), keys.identityCode()]);
    expect(a).toEqual(b);
    if (!a.ok) throw new Error("no code");
    const uid = await uidOf(ME);
    expect(uid).toBe(Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ME))).toString("hex"));
    expect(a.text).toMatch(/^SBH1:[0-9A-F]{64}:[A-Z2-7]{52}$/);
    expect(a.text.slice(5, 69)).toBe(uid.toUpperCase());
    const decoded = decodeIdentity(a.text);
    expect(decoded?.uid).toBe(uid);
    expect(Buffer.from(decoded?.pk ?? []).toString("base64url")).toBe(a.pk);
    expect(await keys.registeredPk()).toBe(a.pk);
    expect((await keys.secret())?.length).toBe(32);
    // Only the sealed pair is kept: neither half shows in the clear.
    expect(kept.get("x25519")).not.toContain(a.pk);
    expect(await keys.register()).toEqual({ ok: true, pk: a.pk });
  });

  it("asks of the lab service go nowhere: the screen gets V0.2's network failure", async () => {
    const { api } = standInApi();
    const keys = polKeyStore({ me: () => ({ id: ME, name: "" }), box: boxOf(api.secret), scratch: spaceScratch(api.scratch) });
    const warn = console.warn;
    console.warn = () => {};
    try {
      expect(await keys.post("/h/1/self", "health/self", { device: "d1" })).toEqual({ ok: false, code: "network" });
    } finally {
      console.warn = warn;
    }
  });
});
