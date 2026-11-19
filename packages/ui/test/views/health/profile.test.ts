/* 个人设置（出生年月、性别、种族）：封好存在本机草稿区；改了会让 seca 重新登记。年龄从出生年月算。 */
import { describe, expect, it } from "vitest";
import { ageOf, createProfile, isComplete } from "../../../src/views/health/profile.ts";

function rig() {
  const scratch = new Map<string, unknown>();
  const forgot: string[] = [];
  const p = createProfile({
    scratch: { get: async (k) => scratch.get(k), set: async (k, v) => void (v === undefined ? scratch.delete(k) : scratch.set(k, v)) },
    box: { seal: async (v) => ({ sealed: JSON.stringify(v) }), open: async (b) => JSON.parse((b as { sealed: string }).sealed) },
    changed: () => void forgot.push("seca"),
  });
  return { p, scratch, forgot };
}

describe("profile", () => {
  it("is empty at first, keeps what is set sealed, and merges later edits", async () => {
    const r = rig();
    expect(await r.p.get()).toEqual({});
    await r.p.set({ birth: "1990-07", gender: "Female" });
    await r.p.set({ ethnicity: "Asian" });
    expect(await r.p.get()).toEqual({ birth: "1990-07", gender: "Female", ethnicity: "Asian" });
    expect(JSON.stringify([...r.scratch.keys()])).toBe('["profile"]');
    expect(isComplete(await r.p.get())).toBe(true);
    expect(isComplete({ birth: "1990-07", gender: "Female" })).toBe(false);
  });

  it("tells the seca flow to register again only when something actually changed", async () => {
    const r = rig();
    await r.p.set({ birth: "1990-07", gender: "Female", ethnicity: "Asian" });
    expect(r.forgot).toHaveLength(1);
    await r.p.set({ gender: "Female" });
    expect(r.forgot).toHaveLength(1);
    await r.p.set({ gender: "Male" });
    expect(r.forgot).toHaveLength(2);
  });

  it("rejects malformed values and works out the age in whole years", async () => {
    const r = rig();
    await expect(r.p.set({ birth: "1990-13" })).rejects.toThrow();
    expect(ageOf("1990-07", Date.UTC(2026, 5, 30))).toBe(35);
    expect(ageOf("1990-07", Date.UTC(2026, 6, 1))).toBe(36);
    /* 填了未来的月份：不显示负数 */
    expect(ageOf("2026-12", Date.UTC(2026, 10, 18))).toBe(0);
  });

  it("edits made at the same time all land (each one waits for the one before)", async () => {
    const r = rig();
    await Promise.all([r.p.set({ birth: "1990-07" }), r.p.set({ gender: "Female" }), r.p.set({ ethnicity: "Asian" })]);
    expect(await r.p.get()).toEqual({ birth: "1990-07", gender: "Female", ethnicity: "Asian" });
  });
});
