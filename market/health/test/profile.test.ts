import { describe, expect, it } from "vitest";
import { ageOf, createProfile, isComplete } from "../src/client/profile.ts";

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

  it("makes the devices start over only when a value already there becomes another, not when an empty one is filled in", async () => {
    const r = rig();
    await r.p.set({ birth: "1990-07", gender: "Female", ethnicity: "Asian" });
    expect(r.forgot).toHaveLength(0);
    await r.p.set({ gender: "Female" });
    expect(r.forgot).toHaveLength(0);
    await r.p.set({ gender: "Male" });
    expect(r.forgot).toHaveLength(1);
  });

  it("rejects malformed values and works out the age in whole years", async () => {
    const r = rig();
    await expect(r.p.set({ birth: "1990-13" })).rejects.toThrow();
    expect(ageOf("1990-07", Date.UTC(2026, 5, 30))).toBe(35);
    expect(ageOf("1990-07", Date.UTC(2026, 6, 1))).toBe(36);
    expect(ageOf("2026-12", Date.UTC(2026, 10, 18))).toBe(0);
  });

  it("edits made at the same time all land (each one waits for the one before)", async () => {
    const r = rig();
    await Promise.all([r.p.set({ birth: "1990-07" }), r.p.set({ gender: "Female" }), r.p.set({ ethnicity: "Asian" })]);
    expect(await r.p.get()).toEqual({ birth: "1990-07", gender: "Female", ethnicity: "Asian" });
  });
});
