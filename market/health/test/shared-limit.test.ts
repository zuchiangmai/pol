import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openLimit, packLimit } from "../src/client/lib/ai/shared-limit.ts";

describe("the shared limit shipped sealed", () => {
  it("opens to the key it sealed, with a fresh AES key and nonce each time, and not when changed", async () => {
    const key = "sk-test-0123456789abcdef0123";
    const a = await packLimit(key);
    const b = await packLimit(key);
    expect(await openLimit(a)).toBe(key);
    expect(a.k).not.toBe(b.k);
    expect(a.iv).not.toBe(b.iv);
    expect(JSON.stringify(a)).not.toContain("sk-");
    expect(await openLimit(null)).toBeNull();
    const bent = { ...a, ct: b.ct };
    await expect(openLimit(bent)).rejects.toThrow();
  });

  it("the source never holds a key in plain text", () => {
    const src = readFileSync(join(import.meta.dirname, "../src/client/lib/ai/shared-limit-data.ts"), "utf8");
    expect(src).not.toMatch(/sk-[\w-]{8,}/);
  });
});
