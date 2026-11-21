import { describe, expect, it } from "vitest";
import { post } from "../src/client/lib/health/proto/request.ts";
import { type FakeOs, fakeOs } from "./fake-os.ts";

const NOW = 1763100000000;
const net = (fetchFn: typeof fetch) => ({ fetch: fetchFn, base: "https://health.example.com", aud: "health.example.com" });
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

interface Seen {
  url: string;
  method: string;
  body: { e: { type: string; body: Record<string, unknown>; at: number }; proof: unknown[] };
}
/* 按顺序回应；记下每次收到的请求 */
const script = (...replies: Array<Response | Error>) => {
  const seen: Seen[] = [];
  const f = (async (url: string, init: RequestInit) => {
    seen.push({ url, method: init.method as string, body: JSON.parse(init.body as string) });
    const r = replies[Math.min(seen.length - 1, replies.length - 1)] as Response | Error;
    if (r instanceof Error) throw r;
    return r.clone();
  }) as unknown as typeof fetch;
  return { f, seen };
};
const never = async () => ({ ok: false as const, code: "network" as const });

describe("post: signed request (protocol 0.1)", () => {
  it("signs with os.detach, adds aud, and POSTs the { jws } as is", async () => {
    const os = await fakeOs({ now: () => NOW });
    const { f, seen } = script(json(200, {}));
    const r = await post(os, net(f), "/h/1/self", "health/self", { pk: "AAAA", device: "seca-mbca-01" }, { reregister: never });
    expect(r).toEqual({ ok: true, body: {} });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe("https://health.example.com/h/1/self");
    expect(seen[0]?.method).toBe("POST");
    expect(os.detached[0]?.type).toBe("health/self");
    expect(os.detached[0]?.body).toEqual({ aud: "health.example.com", pk: "AAAA", device: "seca-mbca-01" });
    expect(seen[0]?.body).toEqual({ jws: os.detached[0]?.jws });
  });
});

describe("post: error codes", () => {
  const run = async (os: FakeOs, ...replies: Array<Response | Error>) => {
    const { f, seen } = script(...replies);
    const r = await post(os, net(f), "/h/1/self", "health/self", {}, { reregister: never });
    return { r, seen };
  };

  it("clock comes back as a code, with no retry", async () => {
    const { r, seen } = await run(await fakeOs(), json(400, { err: "clock" }));
    expect(r).toMatchObject({ ok: false, code: "clock" });
    expect(seen).toHaveLength(1);
  });

  it.each(["bad", "unknown", "busy", "gone", "slow"] as const)("%s is passed through", async (code) => {
    const { r } = await run(await fakeOs(), json(400, { err: code }));
    expect(r).toMatchObject({ ok: false, code });
  });

  it("a network error is its own code and carries the signed request for a verbatim resend", async () => {
    const os = await fakeOs();
    const { r } = await run(os, new TypeError("Failed to fetch"));
    expect(r).toMatchObject({ ok: false, code: "network" });
    expect((r as { signed?: unknown }).signed).toEqual({ jws: os.detached[0]?.jws });
  });

  it("resends the same signed request when given one: no new detach", async () => {
    const os = await fakeOs();
    const first = await run(os, new TypeError("offline"));
    const signed = (first.r as unknown as { signed: never }).signed;
    const { f, seen } = script(json(200, {}));
    const r = await post(os, net(f), "/h/1/self", "health/self", {}, { reregister: never, signed });
    expect(r.ok).toBe(true);
    expect(os.calls.detach).toBe(1);
    expect(seen[0]?.body).toEqual(signed);
  });

  it("a non-JSON or 5xx reply is code 'server'", async () => {
    const { r } = await run(await fakeOs(), new Response("<html>502</html>", { status: 502 }));
    expect(r).toMatchObject({ ok: false, code: "server" });
  });

  it("os.detach throwing (permission withdrawn on the app card) is code 'denied' and nothing is sent", async () => {
    const os = await fakeOs();
    os.denyDetach = true;
    const { r, seen } = await run(os, json(200, {}));
    expect(r).toMatchObject({ ok: false, code: "denied" });
    expect(seen).toHaveLength(0);
  });
});

describe("post: auth re-registers once", () => {
  it("auth, then re-register ok, then a fresh signature and a second send that succeeds", async () => {
    const os = await fakeOs();
    const { f, seen } = script(json(403, { err: "auth" }), json(200, { code: "160010" }));
    let reg = 0;
    const r = await post(
      os,
      net(f),
      "/h/1/self",
      "health/self",
      {},
      {
        reregister: async () => {
          reg++;
          return { ok: true as const };
        },
      },
    );
    expect(r).toEqual({ ok: true, body: { code: "160010" } });
    expect(reg).toBe(1);
    expect(seen).toHaveLength(2);
    expect(os.detached).toHaveLength(2);
  });

  it("auth twice is a final auth, and re-registration happens only once", async () => {
    const os = await fakeOs();
    const { f, seen } = script(json(403, { err: "auth" }));
    let reg = 0;
    const r = await post(
      os,
      net(f),
      "/h/1/self",
      "health/self",
      {},
      {
        reregister: async () => {
          reg++;
          return { ok: true as const };
        },
      },
    );
    expect(r).toMatchObject({ ok: false, code: "auth" });
    expect(reg).toBe(1);
    expect(seen).toHaveLength(2);
  });

  it("if re-registration itself fails, that failure is the result and nothing is resent", async () => {
    const os = await fakeOs();
    const { f, seen } = script(json(403, { err: "auth" }));
    const r = await post(
      os,
      net(f),
      "/h/1/self",
      "health/self",
      {},
      { reregister: async () => ({ ok: false as const, code: "network" as const }) },
    );
    expect(r).toMatchObject({ ok: false, code: "network" });
    expect(seen).toHaveLength(1);
  });

  it("a failed re-registration does not hand back the health/key signature as this request's resend (data-flow analysis 2026-11-16)", async () => {
    const os = await fakeOs();
    const { f } = script(json(403, { err: "auth" }));
    const keySigned = { e: { type: "health/key" }, proof: "x" } as never;
    const r = await post(
      os,
      net(f),
      "/h/1/desk",
      "health/desk",
      {},
      { reregister: async () => ({ ok: false as const, code: "network" as const, signed: keySigned }) },
    );
    expect(r).toMatchObject({ ok: false, code: "network" });
    expect("signed" in r).toBe(false);
  });

  it("retryOn lets a caller also re-register on unknown (protocol 3.3)", async () => {
    const os = await fakeOs();
    const { f } = script(json(404, { err: "unknown" }), json(200, {}));
    const r = await post(
      os,
      net(f),
      "/h/1/self",
      "health/self",
      {},
      { reregister: async () => ({ ok: true as const }), retryOn: ["auth", "unknown"] },
    );
    expect(r.ok).toBe(true);
  });
});
