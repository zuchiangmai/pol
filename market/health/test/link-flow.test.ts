// 连接设备 (link-flow.ts, protocol 3.5): two devices of one person and the backend's relay, which keeps one copy
// per channel, first one wins, taken once. Local only.
import { describe, expect, it } from "vitest";
import { createAccount } from "../src/client/lib/account.ts";
import { linkFlow } from "../src/client/link-flow.ts";

function relay() {
  const kept = new Map<string, string>();
  const fetch = (async (url: string, init?: RequestInit) => {
    const ch = url.split("/").pop() as string;
    const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    if (init?.method === "POST") {
      if (kept.has(ch)) return reply(409, { err: "busy" });
      kept.set(ch, (JSON.parse(String(init.body)) as { ct: string }).ct);
      return reply(200, {});
    }
    const ct = kept.get(ch);
    if (!ct) return reply(404, { err: "unknown" });
    kept.delete(ch);
    return reply(200, { ct });
  }) as unknown as typeof globalThis.fetch;
  return { net: { fetch, base: "https://relay.test" }, kept };
}
function device() {
  const kept = new Map<string, unknown>();
  const scratch = {
    get: async (k: string) => kept.get(k),
    set: async (k: string, v: unknown) => void (v === undefined ? kept.delete(k) : kept.set(k, v)),
  };
  const box = { seal: async (v: unknown) => JSON.stringify(v), open: async (s: string) => JSON.parse(s) };
  return createAccount({ scratch, box });
}

describe("linking a device", () => {
  it("the old device hands its account over; both show the same check code; the new device keeps it only once confirmed", async () => {
    const r = relay();
    const oldOne = device();
    const newOne = device();
    const mine = await oldOne.get(true);
    const give = linkFlow({ account: oldOne, net: r.net, sleep: async () => {} });
    const take = linkFlow({ account: newOne, net: r.net, sleep: async () => {} });

    const j = await take.join();
    const read = give.read(j.text);
    if (!read) throw new Error("not a link code");
    const sent = await give.give(read);
    if (!sent.ok) throw new Error(sent.code);

    const got = await take.wait(j, () => false);
    if (!got.ok) throw new Error(got.code);
    expect(got.got.account).toBe(mine?.id);
    expect(got.got.check).toBe(sent.check);
    // Nothing kept before the person confirms.
    expect(await newOne.get(false)).toBeNull();
    await take.adopt(got.got);
    expect((await newOne.get(false))?.id).toBe(mine?.id);
    expect(r.kept.size).toBe(0);
  });

  it("someone who saw the QR and posted first gives the new device a different check code; the old device's post is refused", async () => {
    const r = relay();
    const oldOne = device();
    await oldOne.get(true);
    const attacker = device();
    const take = linkFlow({ account: device(), net: r.net, sleep: async () => {} });
    const j = await take.join();
    const stolen = linkFlow({ account: attacker, net: r.net }).read(j.text);
    if (!stolen) throw new Error("not a link code");
    const theirs = await linkFlow({ account: attacker, net: r.net }).give(stolen);
    const ours = await linkFlow({ account: oldOne, net: r.net }).give(stolen);
    expect(ours).toEqual({ ok: false, code: "busy", status: 409 });
    const got = await take.wait(j, () => false);
    if (!got.ok || !theirs.ok) throw new Error("no");
    expect(got.got.account).toBe((await attacker.get(false))?.id);
    expect(got.got.account).not.toBe((await oldOne.get(false))?.id);
  });

  it("a code that is not a link code is not read; waiting gives up after ten minutes", async () => {
    const r = relay();
    let t = 0;
    const take = linkFlow({
      account: device(),
      net: r.net,
      sleep: async () => {
        t += 2000;
      },
      now: () => t,
    });
    expect(take.read("SBH1:ABC")).toBeNull();
    const j = await take.join();
    expect(await take.wait(j, () => false)).toEqual({ ok: false, code: "expired" });
  });
});
