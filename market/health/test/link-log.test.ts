// 连接记录 (link-log.ts): this device's own record of the links it took part in, one sealed value per partition.
// Local only: nothing here touches the network.
import { describe, expect, it } from "vitest";
import { boxOf } from "../src/client/lib/box.ts";
import { createLinkLog } from "../src/client/link-log.ts";

function store() {
  const kept = new Map<string, unknown>();
  const scratch = {
    get: async (k: string) => kept.get(k),
    set: async (k: string, v: unknown) => void (v === undefined ? kept.delete(k) : kept.set(k, v)),
  };
  return { kept, scratch };
}
const A = "a".repeat(64);
const B = "b".repeat(64);

describe("连接记录", () => {
  it("adds, lists newest first, and keeps two accounts apart", async () => {
    const { scratch } = store();
    let t = 1000;
    const log = createLinkLog({ scratch, box: boxOf(async () => new Uint8Array(32).fill(7)), now: () => t++ });
    expect(await log.list(A)).toEqual({ ok: true, entries: [] });
    await log.add(A, { dir: "gave", check: "1111 2222" });
    await log.add(A, { dir: "got", check: "3333 4444" });
    await log.add(B, { dir: "got", check: "5555 6666" });
    const a = await log.list(A);
    if (!a.ok) throw new Error("unreadable");
    expect(a.entries.map((e) => [e.dir, e.check, e.at])).toEqual([
      ["got", "3333 4444", 1001],
      ["gave", "1111 2222", 1000],
    ]);
    expect(a.entries[0]?.id).toMatch(/^[A-Za-z0-9_-]{11}$/);
    const b = await log.list(B);
    expect(b.ok && b.entries.map((e) => e.check)).toEqual(["5555 6666"]);
  });

  it("is one sealed value: neither the key nor what is stored shows the account id or a check code", async () => {
    const { kept, scratch } = store();
    const log = createLinkLog({ scratch, box: boxOf(async () => new Uint8Array(32).fill(7)) });
    await log.add(A, { dir: "gave", check: "1111 2222" });
    expect([...kept.keys()]).toEqual(["links"]);
    const raw = String(kept.get("links"));
    expect(raw).not.toContain(A.slice(0, 16));
    expect(raw).not.toContain("1111");
    expect(raw).not.toContain("gave");
  });

  it("two adds at once both stay", async () => {
    const { scratch } = store();
    const log = createLinkLog({ scratch, box: boxOf(async () => new Uint8Array(32).fill(7)) });
    await Promise.all([log.add(A, { dir: "gave", check: "1" }), log.add(A, { dir: "got", check: "2" })]);
    const l = await log.list(A);
    expect(l.ok && l.entries.length).toBe(2);
  });

  it("a value it can't open is reported, never taken for none, and an add leaves it as it was", async () => {
    const { kept, scratch } = store();
    await createLinkLog({ scratch, box: boxOf(async () => new Uint8Array(32).fill(7)) }).add(A, { dir: "gave", check: "1" });
    const before = kept.get("links");
    const other = createLinkLog({ scratch, box: boxOf(async () => new Uint8Array(32).fill(8)) });
    expect(await other.list(A)).toEqual({ ok: false });
    await expect(other.add(A, { dir: "got", check: "2" })).rejects.toThrow();
    expect(kept.get("links")).toBe(before);
    // The chain goes on after a refused add.
    await expect(other.add(A, { dir: "got", check: "3" })).rejects.toThrow();
  });
});
