import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { gpuVerdict, verifyGpu } from "../src/client/lib/ai/nras.ts";
import { PHALA } from "../src/client/lib/ai/trust.ts";

const NONCE = "ab".repeat(32);
const OTHER = "cd".repeat(32);
const NAMES = ["GPU-0", "GPU-1", "GPU-2", "GPU-3"] as const;

const jwtOf = (name: string) => `${name}.token.sig`;
const sound = {
  measres: "success",
  dbgstat: "disabled",
  secboot: true,
  "x-nvidia-gpu-attestation-report-nonce-match": true,
  eat_nonce: NONCE,
};
const arbFlaw = fc.constantFrom<Record<string, unknown>>(
  { measres: "fail" },
  { dbgstat: "enabled" },
  { secboot: false },
  { "x-nvidia-gpu-attestation-report-nonce-match": false },
  { eat_nonce: OTHER },
);

const platformOf = (listed: readonly string[], forged: readonly string[], nonce: string, overall: unknown) => ({
  "x-nvidia-overall-att-result": overall,
  eat_nonce: nonce,
  submods: Object.fromEntries(
    listed.map((n) => [
      n,
      ["DIGEST", ["SHA-256", forged.includes(n) ? "00".repeat(32) : bytesToHex(sha256(new TextEncoder().encode(jwtOf(n))))]],
    ]),
  ),
});

describe("judging NVIDIA's verdict, over generated platforms and GPU tokens", () => {
  it("passes only when the platform lists a GPU and every listed GPU has its own sound token, and no other token is given (fix 123cc0632)", () => {
    fc.assert(
      fc.property(
        fc.subarray([...NAMES]),
        fc.subarray([...NAMES]),
        fc.dictionary(fc.constantFrom(...NAMES), arbFlaw),
        fc.subarray([...NAMES]),
        fc.constantFrom(NONCE, NONCE, OTHER),
        fc.constantFrom<unknown>(true, true, false, "true"),
        (listed, tokens, flaws, forged, platformNonce, overall) => {
          const gpus = Object.fromEntries(tokens.map((n) => [n, { jwt: jwtOf(n), claims: { ...sound, hwmodel: "GH100", ...flaws[n] } }]));
          const checks = gpuVerdict(platformOf(listed, forged, platformNonce, overall), gpus, NONCE);
          const good =
            overall === true &&
            platformNonce === NONCE &&
            listed.length > 0 &&
            listed.every((n) => tokens.includes(n)) &&
            tokens.every((n) => listed.includes(n) && !Object.hasOwn(flaws, n) && !forged.includes(n));
          expect(checks.every((c) => c.status === "pass")).toBe(good);
          expect(checks.every((c) => c.id === "up-5" && (c.status === "pass" || c.status === "fail"))).toBe(true);
          for (const n of listed.filter((x) => !tokens.includes(x))) {
            expect(checks).toContainEqual({ id: "up-5", status: "fail", detail: `${n}: no GPU token` });
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("GPU evidence when NVIDIA can't be reached, over generated outages", () => {
  const arbOutage = fc.constantFrom("proxy 502", "proxy 429", "proxy 503", "proxy down", "keys down", "keys 500", "keys 404");
  const fetchOf = (outage: string) => async (url: string) => {
    if (url === PHALA.nrasJwks) {
      if (outage === "keys down") throw new TypeError("fetch failed");
      return new Response("", { status: Number(outage.slice(5)) });
    }
    if (outage === "proxy down") throw new TypeError("fetch failed");
    if (outage.startsWith("proxy")) return new Response("", { status: Number(outage.slice(6)) });
    return new Response(JSON.stringify([["JWT", "a.b.c"], {}]));
  };

  it("skips and never passes or fails on the outage alone, and keeps a nonce mismatch already found as a failure (fix 123cc0632)", async () => {
    await fc.assert(
      fc.asyncProperty(arbOutage, fc.boolean(), fc.integer({ min: 0, max: 3 }), async (outage, matches, evidence) => {
        const payload = JSON.stringify({ nonce: matches ? NONCE : OTHER, evidence_list: Array.from({ length: evidence }, () => ({})) });
        const checks = await verifyGpu(payload, NONCE, fetchOf(outage), Date.UTC(2026, 11, 3));
        expect(checks.map((c) => c.status)).toEqual([matches ? "pass" : "fail", "skip"]);
        expect(checks.at(-1)?.detail).toMatch(/^GPU verification unavailable: /);
      }),
      { numRuns: 100 },
    );
  });
});
