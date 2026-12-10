import { describe, expect, it } from "vitest";
import { accountKeyStore } from "../src/client/account-keys.ts";
import { deviceOf, requestSelfCode, scanTarget } from "../src/client/devices/self-flow.ts";
import { createAccount } from "../src/client/lib/account.ts";
import { type FakeOs, fakeOs } from "./fake-os.ts";

function createKeyStore(os: FakeOs, n: { fetch: typeof fetch; base: string; aud: string }) {
  const account = createAccount({ scratch: os.scratch, box: os.box });
  return accountKeyStore({ scratch: os.scratch, detach: account.detach }, account, n);
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const script = (...replies: Array<Response | Error>) => {
  const seen: { url: string; e: { type: string; body: Record<string, unknown> } }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    const b = JSON.parse(init.body as string);
    const [h, p] = String(b.jws).split(".") as [string, string];
    const typ = String(JSON.parse(Buffer.from(h, "base64url").toString()).typ);
    seen.push({ url, e: { type: typ.replace("-", "/"), body: JSON.parse(Buffer.from(p, "base64url").toString()) } });
    const r = replies[Math.min(seen.length - 1, replies.length - 1)];
    if (r instanceof Error) throw r;
    return (r as Response).clone();
  }) as unknown as typeof fetch;
  return { f, seen };
};
const net = (f: typeof fetch) => ({ fetch: f, base: "https://health.example.com", aud: "health.example.com" });

describe("device from the address", () => {
  it("reads d/<device> and refuses anything else", () => {
    expect(deviceOf("d/seca-mbca-01")).toBe("seca-mbca-01");
    expect(deviceOf("d/seca-mbca-01/")).toBe("seca-mbca-01");
    for (const bad of ["", "d", "d/", "d/UPPER", "d/a/b", "d/a b", "id", "whoop", `d/${"a".repeat(65)}`])
      expect(deviceOf(bad), bad).toBeNull();
  });

  it("reads a scanned code as a device's self-test or short-code page, on this site or the one the codes are printed for", () => {
    const here = "https://city.example.com/health/d/";
    expect(scanTarget("https://zuchiangmai.com/health/s/seca-mbca-01", here)).toBe("health/s/seca-mbca-01");
    expect(scanTarget("https://zuchiangmai.com/health/s/forcedecks-01", here)).toBe("health/s/forcedecks-01");
    expect(scanTarget(" https://zuchiangmai.com/health/s/kickr-01/?x=1#y ", here)).toBe("health/s/kickr-01");
    expect(scanTarget("https://city.example.com/health/s/kickr-01", here)).toBe("health/s/kickr-01");
    expect(scanTarget("https://city.example.com/health/d/seca-1", here)).toBe("health/d/seca-1");
    expect(scanTarget("https://evil.example.com/health/s/kickr-01", here)).toBeNull();
    expect(scanTarget("http://zuchiangmai.com/health/s/kickr-01", here)).toBeNull();
    expect(scanTarget("https://zuchiangmai.com.evil.com/health/s/kickr-01", here)).toBeNull();
    expect(scanTarget("https://zuchiangmai.com/health/s/seca/1", here)).toBeNull();
    expect(scanTarget("https://zuchiangmai.com/health/room/kickr-01", here)).toBeNull();
    expect(scanTarget("https://zuchiangmai.com/health/s/UPPER", here)).toBeNull();
    expect(scanTarget("SBH1:ABC", here)).toBeNull();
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
    expect(seen[1]?.url).toBe("https://health.example.com/h/1/self");
    expect(seen[1]?.e.body).toMatchObject({ device: "seca-mbca-01", pk: await keys.registeredPk() });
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

  it("asks nothing of the person: the health account is made on the spot", async () => {
    const os = await fakeOs();
    const { f } = script(json(200, {}), json(200, { code: "160010", until: 1 }));
    expect(await requestSelfCode(createKeyStore(os, net(f)), "d-1")).toMatchObject({ ok: true, code: "160010" });
  });

  it("a reply that is not a six digit code is a server error, and network errors pass through", async () => {
    const os = await fakeOs();
    const a = script(json(200, {}), json(200, { code: "12", until: 1 }));
    expect(await requestSelfCode(createKeyStore(os, net(a.f)), "d-1")).toEqual({ ok: false, code: "server" });
    const os2 = await fakeOs();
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
