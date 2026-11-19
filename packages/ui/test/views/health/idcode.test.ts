/* 开发指导 M2「health-idcode」：没点身份码前草稿区无钥匙、无请求；登记失败不显示码；auth 后重新登记只一次 */
import { describe, expect, it } from "vitest";
import { decodeIdentity } from "../../../src/views/health/lib/health/proto/qr.ts";
import { createKeyStore } from "../../../src/views/health/lib/health/store/keys.ts";
import { b64url } from "../../../src/views/health/lib/v02/did.js";
import { fakeOs } from "./fake-os.ts";

const NOW = 1763100000000;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

interface Seen {
  url: string;
  body: { e: { type: string; body: Record<string, unknown> } };
}
const script = (...replies: Array<Response | Error | (() => Response)>) => {
  const seen: Seen[] = [];
  const f = (async (url: string, init: RequestInit) => {
    seen.push({ url, body: JSON.parse(init.body as string) });
    const r = replies[Math.min(seen.length - 1, replies.length - 1)];
    if (r instanceof Error) throw r;
    return typeof r === "function" ? r() : (r as Response).clone();
  }) as unknown as typeof fetch;
  return { f, seen };
};
const net = (f: typeof fetch) => ({ fetch: f, base: "https://health.example.com", aud: "health.example.com" });

describe("boot and mount touch nothing (protocol 1: no key, no registration, no request at boot)", () => {
  it("importing the module and calling createKeyStore leaves the scratch pad empty and sends nothing", async () => {
    const os = await fakeOs({ now: () => NOW });
    const { f, seen } = script(json(200, {}));
    const reads: string[] = [];
    const get = os.scratch.get;
    os.scratch.get = async (k: string) => {
      reads.push(k);
      return get(k);
    };
    createKeyStore(os, net(f));
    expect(os.store.size).toBe(0);
    expect(reads).toEqual([]);
    expect(seen).toHaveLength(0);
    expect(os.calls).toEqual({ didOf: 0, save: 0, detach: 0 });
  });

  it("peeking at state (registered key, cursor) does not generate a key either", async () => {
    const os = await fakeOs();
    const { f, seen } = script(json(200, {}));
    const keys = createKeyStore(os, net(f));
    expect(await keys.registeredPk()).toBeNull();
    expect(await keys.secret()).toBeNull();
    expect(os.store.size).toBe(0);
    expect(seen).toHaveLength(0);
  });
});

describe("identityCode: the first tap generates, registers, then returns the text", () => {
  it("returns SBH1 text that decodes to this identity and the registered public key", async () => {
    const os = await fakeOs({ now: () => NOW });
    const { f, seen } = script(json(200, {}));
    const keys = createKeyStore(os, net(f));
    const r = await keys.identityCode();
    if (!r.ok) throw new Error(`expected ok, got ${r.code}`);
    const decoded = decodeIdentity(r.text);
    expect(decoded?.uid).toBe(os.me().id);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe("https://health.example.com/h/1/key");
    expect(seen[0]?.body.e.type).toBe("health/key");
    expect(seen[0]?.body.e.body).toEqual({ aud: "health.example.com", pk: b64url(decoded?.pk as Uint8Array) });
    expect(await keys.registeredPk()).toBe(b64url(decoded?.pk as Uint8Array));
  });

  it("stores the private key only sealed by os.box", async () => {
    const os = await fakeOs();
    const { f } = script(json(200, {}));
    const keys = createKeyStore(os, net(f));
    await keys.identityCode();
    const sk = await keys.secret();
    expect(sk).toHaveLength(32);
    const dump = JSON.stringify([...os.store.entries()]);
    expect(dump).not.toContain(b64url(sk as Uint8Array));
    expect(dump).not.toContain([...(sk as Uint8Array)].join(","));
  });

  it("a second tap, even from a fresh store object, reuses the key", async () => {
    const os = await fakeOs();
    const { f, seen } = script(json(200, {}));
    const a = await createKeyStore(os, net(f)).identityCode();
    const b = await createKeyStore(os, net(f)).identityCode();
    expect(a).toEqual(b);
    expect(seen[1]?.body.e.body.pk).toBe(seen[0]?.body.e.body.pk);
  });

  it("a failed registration shows no code and leaves the key unregistered", async () => {
    const os = await fakeOs();
    const { f } = script(new TypeError("offline"));
    const keys = createKeyStore(os, net(f));
    const r = await keys.identityCode();
    expect(r).toMatchObject({ ok: false, code: "network" });
    expect(await keys.registeredPk()).toBeNull();
  });

  it("only an empty {} counts as registered", async () => {
    const os = await fakeOs();
    const { f } = script(json(200, { ok: true }));
    const keys = createKeyStore(os, net(f));
    expect(await keys.identityCode()).toMatchObject({ ok: false, code: "server" });
    expect(await keys.registeredPk()).toBeNull();
  });

  it("uses the sibian identity as it is: it never asks for a name or an account, even when none is saved", async () => {
    const os = await fakeOs({ ready: false });
    const { f } = script(json(200, {}));
    const r = await createKeyStore(os, net(f)).identityCode();
    expect(r).toMatchObject({ ok: true });
    expect(os.calls.save).toBe(0);
    expect(os.savedNotes).toEqual([]);
  });
});

describe("registerKey body (protocol 3.1, P1)", () => {
  it("never-migrated identities send no did", async () => {
    const os = await fakeOs({ did: null });
    const { f, seen } = script(json(200, {}));
    await createKeyStore(os, net(f)).register();
    expect(seen[0]?.body.e.body).not.toHaveProperty("did");
  });

  it("migrated identities send exactly {log, witness} from os.didOf(me.id)", async () => {
    const log = [{ versionId: "1-abc" }];
    const witness = [{ proof: "w" }];
    const did = { did: "did:webvh:x", scid: "x", versions: [], log, witness, assert: new Set(["k"]), auth: new Set(["k"]) };
    const os = await fakeOs({ did });
    const { f, seen } = script(json(200, {}));
    await createKeyStore(os, net(f)).register();
    expect(seen[0]?.body.e.body.did).toEqual({ log, witness });
  });
});

describe("auth after the signing key changed (protocol 0.1, 3.1)", () => {
  it("re-registers once with the new did, then the request goes through", async () => {
    const os = await fakeOs({ now: () => NOW });
    const { f: reg, seen: regSeen } = script(json(200, {}));
    const keys = createKeyStore(os, net(reg));
    await keys.identityCode();
    const did = { did: "d", scid: "s", versions: [], log: [{ v: 2 }], witness: [], assert: new Set<string>(), auth: new Set<string>() };
    os.setDid(did);
    const { f, seen } = script(json(403, { err: "auth" }), json(200, {}), json(200, { code: "160010", until: 1 }));
    const k2 = createKeyStore(os, net(f));
    const r = await k2.post("/h/1/self", "health/self", { device: "seca-mbca-01", pk: (await k2.registeredPk()) as string });
    expect(r).toEqual({ ok: true, body: { code: "160010", until: 1 } });
    expect(seen.map((s) => s.body.e.type)).toEqual(["health/self", "health/key", "health/self"]);
    expect(seen[1]?.body.e.body.did).toEqual({ log: [{ v: 2 }], witness: [] });
    expect(regSeen).toHaveLength(1);
  });

  it("still auth after re-registering is a final auth: exactly one re-registration", async () => {
    const os = await fakeOs();
    const { f, seen } = script(json(200, {}), json(403, { err: "auth" }), json(200, {}), json(403, { err: "auth" }));
    const keys = createKeyStore(os, net(f));
    await keys.register();
    const r = await keys.post("/h/1/self", "health/self", { device: "d" });
    expect(r).toMatchObject({ ok: false, code: "auth" });
    expect(seen.map((s) => s.body.e.type)).toEqual(["health/key", "health/self", "health/key", "health/self"]);
  });
});

describe("cursor and drop count live in the scratch pad, one per public key", () => {
  it("round-trips and does not mix public keys", async () => {
    const os = await fakeOs();
    const { f } = script(json(200, {}));
    const keys = createKeyStore(os, net(f));
    expect(await keys.cursor("pkA")).toBeNull();
    await keys.setCursor("pkA", 9041);
    await keys.setCursor("pkB", 7);
    expect(await keys.cursor("pkA")).toBe(9041);
    expect(await keys.cursor("pkB")).toBe(7);
    expect(await keys.drops("pkA")).toBe(0);
    await keys.addDrop("pkA");
    await keys.addDrop("pkA");
    expect(await keys.drops("pkA")).toBe(2);
    expect(await keys.drops("pkB")).toBe(0);
    await keys.resetCursor("pkA");
    expect(await keys.cursor("pkA")).toBeNull();
    expect(await keys.drops("pkA")).toBe(2);
  });

  it("the cursor survives a new store object (it is in the scratch pad)", async () => {
    const os = await fakeOs();
    const { f } = script(json(200, {}));
    await createKeyStore(os, net(f)).setCursor("pkA", 5);
    expect(await createKeyStore(os, net(f)).cursor("pkA")).toBe(5);
  });
});
