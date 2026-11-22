// 连接设备 (link-flow.ts, protocol 3.5): two devices of one person and the backend's relay, which keeps one copy
// per channel, first one wins, taken once. Local only.
import { describe, expect, it } from "vitest";
import { createAccount } from "../src/client/lib/account.ts";
import { type LinkDeps, linkFlow } from "../src/client/link-flow.ts";
import { createLinkLog, type LinkLog } from "../src/client/link-log.ts";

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
function device(kept = new Map<string, unknown>()) {
  const scratch = {
    get: async (k: string) => kept.get(k),
    set: async (k: string, v: unknown) => void (v === undefined ? kept.delete(k) : kept.set(k, v)),
  };
  const box = { seal: async (v: unknown) => JSON.stringify(v), open: async (s: string) => JSON.parse(s) };
  const account = createAccount({ scratch, box });
  return Object.assign(account, { log: createLinkLog({ scratch, box }) });
}
type Device = ReturnType<typeof device>;
/** A device's link flow, recording into its own log unless the test gives another */
const flow = (dev: Device, net: LinkDeps["net"], o: Partial<LinkDeps> = {}) => linkFlow({ account: dev, net, log: dev.log, ...o });
const records = async (dev: Device, account: string | undefined) => {
  const l = await dev.log.list(account ?? "");
  if (!l.ok) throw new Error("unreadable");
  return l.entries.map((e) => [e.dir, e.check]);
};

describe("linking a device", () => {
  it("the old device hands its account over; both show the same check code; the new device keeps it only once confirmed", async () => {
    const r = relay();
    const oldOne = device();
    const newOne = device();
    const mine = await oldOne.get(true);
    const give = flow(oldOne, r.net, { sleep: async () => {} });
    const take = flow(newOne, r.net, { sleep: async () => {} });

    const j = await take.join();
    const read = give.read(j.text);
    if (!read) throw new Error("not a link code");
    const sent = await give.give(read);
    if (!sent.ok) throw new Error(sent.code);

    const got = await take.wait(j, () => false);
    if (!got.ok) throw new Error(got.code);
    expect(got.got.account).toBe(mine?.id);
    expect(got.got.check).toBe(sent.check);
    // Nothing kept, nothing recorded, before the person confirms.
    expect(await newOne.get(false)).toBeNull();
    expect(await records(newOne, mine?.id)).toEqual([]);
    await take.adopt(got.got);
    expect((await newOne.get(false))?.id).toBe(mine?.id);
    expect(r.kept.size).toBe(0);
    // Each side records the link under the account, with the check code both showed.
    expect(await records(oldOne, mine?.id)).toEqual([["gave", sent.check]]);
    expect(await records(newOne, mine?.id)).toEqual([["got", sent.check]]);
  });

  it("someone who saw the QR and posted first gives the new device a different check code; the old device's post is refused", async () => {
    const r = relay();
    const oldOne = device();
    await oldOne.get(true);
    const attacker = device();
    const take = flow(device(), r.net, { sleep: async () => {} });
    const j = await take.join();
    const stolen = flow(attacker, r.net).read(j.text);
    if (!stolen) throw new Error("not a link code");
    const theirs = await flow(attacker, r.net).give(stolen);
    const ours = await flow(oldOne, r.net).give(stolen);
    expect(ours).toEqual({ ok: false, code: "busy", status: 409 });
    // A refused handover is not recorded.
    expect(await records(oldOne, (await oldOne.get(false))?.id)).toEqual([]);
    const got = await take.wait(j, () => false);
    if (!got.ok || !theirs.ok) throw new Error("no");
    expect(got.got.account).toBe((await attacker.get(false))?.id);
    expect(got.got.account).not.toBe((await oldOne.get(false))?.id);
  });

  it("a code that is not a link code is not read; waiting gives up after ten minutes", async () => {
    const r = relay();
    let t = 0;
    const take = flow(device(), r.net, {
      sleep: async () => {
        t += 2000;
      },
      now: () => t,
    });
    expect(take.read("SBH1:ABC")).toBeNull();
    const j = await take.join();
    expect(await take.wait(j, () => false)).toEqual({ ok: false, code: "expired" });
  });

  it("records under the account sealed, not a stale one; no record when the relay can't be reached; a failing record never fails a link", async () => {
    const r = relay();
    const oldOne = device();
    const mine = await oldOne.get(true);
    const take = flow(device(), r.net, { sleep: async () => {} });
    const j = await take.join();
    const read = flow(oldOne, r.net).read(j.text);
    if (!read) throw new Error("not a link code");

    const offline = {
      base: "https://relay.test",
      fetch: (async () => Promise.reject(new TypeError("offline"))) as unknown as typeof fetch,
    };
    expect(await flow(oldOne, offline).give(read)).toEqual({ ok: false, code: "network" });
    expect(await records(oldOne, mine?.id)).toEqual([]);

    const broken: Pick<LinkLog, "add"> = { add: async () => Promise.reject(new Error("box")) };
    const sent = await flow(oldOne, r.net, { log: broken }).give(read);
    expect(sent.ok).toBe(true);
    const got = await take.wait(j, () => false);
    if (!got.ok) throw new Error(got.code);
    await flow(device(), r.net, { log: broken }).adopt(got.got);
  });

  it("a tab whose account another tab replaced hands over, and records, the account it sealed", async () => {
    const r = relay();
    const shared = new Map<string, unknown>();
    const tabA = device(shared);
    const tabB = device(shared);
    const stale = await tabA.get(true);
    const other = device();
    const theirs = await other.get(true);
    const amk = await other.amk();
    if (!amk) throw new Error("no amk");
    await tabB.adopt(amk);
    const take = flow(device(), r.net, { sleep: async () => {} });
    const j = await take.join();
    const read = flow(tabA, r.net).read(j.text);
    if (!read) throw new Error("not a link code");
    const sent = await flow(tabA, r.net).give(read);
    const got = await take.wait(j, () => false);
    if (!sent.ok || !got.ok) throw new Error("no");
    expect(got.got.account).toBe(theirs?.id);
    expect(got.got.check).toBe(sent.check);
    expect(await records(tabA, theirs?.id)).toEqual([["gave", sent.check]]);
    expect(await records(tabA, stale?.id)).toEqual([]);
  });
});
