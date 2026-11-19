/* 自助短码流程（协议 3.3）：深链解析、扫码解析、拿码的各种结果。 */
import { describe, expect, it } from "vitest";
import { createKeyStore } from "../../../src/views/health/lib/health/store/keys.ts";
import { deviceFromScan, deviceOf, requestSelfCode } from "../../../src/views/health/self-flow.ts";
import { fakeOs } from "./fake-os.ts";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const script = (...replies: Array<Response | Error>) => {
  const seen: { url: string; e: { type: string; body: Record<string, unknown> } }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    const b = JSON.parse(init.body as string);
    seen.push({ url, e: b.e });
    const r = replies[Math.min(seen.length - 1, replies.length - 1)];
    if (r instanceof Error) throw r;
    return r.clone();
  }) as unknown as typeof fetch;
  return { f, seen };
};
const net = (f: typeof fetch) => ({ fetch: f, base: "https://health.example.com", aud: "health.example.com" });

describe("device from the address", () => {
  it("reads d/<device> and refuses anything else", () => {
    expect(deviceOf("d/seca-mbca-01")).toBe("seca-mbca-01");
    expect(deviceOf("d/seca-mbca-01/")).toBe("seca-mbca-01");
    for (const bad of ["", "d", "d/", "d/UPPER", "d/a/b", "d/a b", "id", "whoop", `d/${"a".repeat(65)}`]) expect(deviceOf(bad), bad).toBeNull();
  });

  it("reads a scanned address only when it is this site's device page", () => {
    const prefix = "https://city.example.com/health/d/";
    expect(deviceFromScan("https://city.example.com/health/d/seca-1", prefix)).toBe("seca-1");
    expect(deviceFromScan(" https://city.example.com/health/d/seca-1?x=1#y ", prefix)).toBe("seca-1");
    expect(deviceFromScan("https://evil.example.com/health/d/seca-1", prefix)).toBeNull();
    expect(deviceFromScan("https://city.example.com/health/d/seca/1", prefix)).toBeNull();
    expect(deviceFromScan("SBH1:ABC", prefix)).toBeNull();
  });
});

describe("requestSelfCode", () => {
  it("registers the key first if needed, then asks for a code for this device and key", async () => {
    const os = await fakeOs();
    const { f, seen } = script(json(200, {}), json(200, { code: "160010", until: 1763103600000 }));
    const keys = createKeyStore(os, net(f));
    const r = await requestSelfCode(keys, "seca-mbca-01");
    expect(r).toEqual({ ok: true, code: "160010", until: 1763103600000 });
    expect(seen.map((s) => s.e.type)).toEqual(["health/key", "health/self"]);
    expect(seen[1].url).toBe("https://health.example.com/h/1/self");
    expect(seen[1].e.body).toMatchObject({ device: "seca-mbca-01", pk: await keys.registeredPk() });
  });

  it("does not register again when the key is already registered", async () => {
    const os = await fakeOs();
    const { f, seen } = script(json(200, {}), json(200, { code: "160010", until: 1 }), json(200, { code: "160010", until: 1 }));
    const keys = createKeyStore(os, net(f));
    await requestSelfCode(keys, "d-1");
    await requestSelfCode(keys, "d-1");
    expect(seen.map((s) => s.e.type)).toEqual(["health/key", "health/self", "health/self"]);
  });

  it("gone: this device is not open for self service", async () => {
    const os = await fakeOs();
    const { f } = script(json(200, {}), json(410, { err: "gone" }));
    expect(await requestSelfCode(createKeyStore(os, net(f)), "d-1")).toMatchObject({ ok: false, code: "gone" });
  });

  it("unknown: registers again and asks once more", async () => {
    const os = await fakeOs();
    const { f, seen } = script(json(200, {}), json(404, { err: "unknown" }), json(200, {}), json(200, { code: "160020", until: 2 }));
    const r = await requestSelfCode(createKeyStore(os, net(f)), "d-1");
    expect(r).toMatchObject({ ok: true, code: "160020" });
    expect(seen.map((s) => s.e.type)).toEqual(["health/key", "health/self", "health/key", "health/self"]);
  });

  it("uses the sibian identity as it is: no name or account is asked for, even when none is saved", async () => {
    const os = await fakeOs({ ready: false });
    const { f } = script(json(200, {}), json(200, { code: "160010", until: 1 }));
    expect(await requestSelfCode(createKeyStore(os, net(f)), "d-1")).toMatchObject({ ok: true, code: "160010" });
    expect(os.calls.save).toBe(0);
  });

  it("a reply that is not a six digit code is a server error, and network errors pass through", async () => {
    const os = await fakeOs();
    const a = script(json(200, {}), json(200, { code: "12", until: 1 }));
    expect(await requestSelfCode(createKeyStore(os, net(a.f)), "d-1")).toEqual({ ok: false, code: "server" });
    const os2 = await fakeOs({ fill: 4 });
    const b = script(json(200, {}), new TypeError("offline"));
    expect(await requestSelfCode(createKeyStore(os2, net(b.f)), "d-1")).toMatchObject({ ok: false, code: "network" });
  });

  it("a bad device id never reaches the network", async () => {
    const os = await fakeOs();
    const { f, seen } = script(json(200, {}));
    expect(await requestSelfCode(createKeyStore(os, net(f)), "../x")).toEqual({ ok: false, code: "gone" });
    expect(seen).toHaveLength(0);
  });
});
