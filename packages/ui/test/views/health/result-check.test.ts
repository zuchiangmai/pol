/* checkResult 里「永远验不过」和「稍后再试」要分开：前者丢掉，后者才让游标等。
   以前嵌套过深的文件和 by 写坏的员工记录都落在「稍后」，收件箱游标卡在它上面，后面的结果全被挡住，直到后端 7 天后把它删掉。 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../../../src/views/health/lib/v02/record.js", async (orig) => ({ ...(await orig<Record<string, unknown>>()), intrinsic: async () => "ok" }));
const { checkResult } = await import("../../../src/views/health/lib/health/proto/result.ts");
const { bytesOf, sha256 } = await import("../../../src/views/health/lib/v02/sign.js");

const ME = "a".repeat(64);
const base = { v: 1, uid: ME, id: "0193a5c2-7e1f-7b3a-9c4d-2f6e8a1b5c91", src: "lab:seca", at: 1, obs: [] as unknown[] };

describe("checkResult: what can never verify is dropped", () => {
  it("a deeply nested field makes the canonical form blow up: drop, do not throw", async () => {
    const n = 200_000;
    const base2 = JSON.stringify({ ...base, sig: { key: "did:key:zx", s: "AA" } });
    const text = `${base2.slice(0, -1)},"extra":${"[".repeat(n)}1${"]".repeat(n)}}`;
    const r = await checkResult(text, { me: ME, labKeys: [], assertOf: async () => null });
    expect(r).toEqual({ ok: false, drop: "parse" });
  });

  it("a staff record whose `by` is not a 64-hex identity is dropped, not retried forever", async () => {
    const doc = { ...base, src: "staff:x" };
    const h = await sha256(bytesOf(doc));
    for (const by of [null, "zz", "A".repeat(64), "1".repeat(63), 7]) {
      const withRec = { ...doc, sig: { rec: { e: { type: "health/result", deps: [], links: [], body: { h }, by, key: "did:key:z6Mkfake" } } } };
      let asked = 0;
      const r = await checkResult(JSON.stringify(withRec), {
        me: ME,
        labKeys: [],
        assertOf: async () => {
          asked++;
          return null;
        },
      });
      expect(r, String(by)).toEqual({ ok: false, drop: "signer" });
      expect(asked).toBe(0);
    }
  });

  it("an honest 64-hex `by` that cannot be looked up yet is still `later`, as the protocol says", async () => {
    const doc = { ...base, src: "staff:x" };
    const h = await sha256(bytesOf(doc));
    const withRec = { ...doc, sig: { rec: { e: { type: "health/result", deps: [], links: [], body: { h }, by: "b".repeat(64), key: "did:key:z6Mkfake" } } } };
    const r = await checkResult(JSON.stringify(withRec), { me: ME, labKeys: [], assertOf: async () => null });
    expect(r).toEqual({ ok: false, later: true });
  });

  it("a failing lookup stays `later` (the throw is the caller's to handle, not turned into a drop)", async () => {
    const doc = { ...base, src: "staff:x" };
    const h = await sha256(bytesOf(doc));
    const withRec = { ...doc, sig: { rec: { e: { type: "health/result", deps: [], links: [], body: { h }, by: "b".repeat(64), key: "did:key:z6Mkfake" } } } };
    await expect(
      checkResult(JSON.stringify(withRec), {
        me: ME,
        labKeys: [],
        assertOf: async () => {
          throw new Error("offline");
        },
      }),
    ).rejects.toThrowError("offline");
  });
});
