import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { describe, expect, it } from "vitest";
import { gpuVerdict, verifyGpu } from "../src/client/lib/ai/nras.ts";
import { PHALA } from "../src/client/lib/ai/trust.ts";
import { tcbNote } from "../src/client/lib/ai/upstream.ts";

const NONCE = "ab".repeat(32);
const payload = (nonce: string) => JSON.stringify({ nonce, evidence_list: [] });

describe("GPU evidence when NVIDIA can't be reached", () => {
  it("keeps a nonce mismatch as a failure when the proxy is down", async () => {
    const checks = await verifyGpu(payload("cd".repeat(32)), NONCE, async () => new Response("", { status: 503 }));
    expect(checks.some((c) => c.status === "fail")).toBe(true);
    expect(checks.some((c) => c.status === "skip")).toBe(true);
  });

  it("keeps a nonce mismatch as a failure when the proxy can't be reached", async () => {
    const checks = await verifyGpu(payload("cd".repeat(32)), NONCE, async () => {
      throw new TypeError("fetch failed");
    });
    expect(checks.some((c) => c.status === "fail")).toBe(true);
  });

  it("skips, not fails, when NVIDIA's key list can't be fetched", async () => {
    const checks = await verifyGpu(payload(NONCE), NONCE, async (url) => {
      if (url === PHALA.nrasJwks) throw new TypeError("fetch failed");
      return new Response(JSON.stringify([["JWT", "a.b.c"], {}]));
    });
    expect(checks.map((c) => c.status)).toEqual(["pass", "skip"]);
  });
});

describe("judging NVIDIA's verdict", () => {
  const gpu = (name: string) => {
    const jwt = `${name}.token.sig`;
    return {
      jwt,
      claims: {
        measres: "success",
        dbgstat: "disabled",
        secboot: true,
        "x-nvidia-gpu-attestation-report-nonce-match": true,
        eat_nonce: NONCE,
        hwmodel: "GH100",
      },
    };
  };
  const plat = (names: string[]) => ({
    "x-nvidia-overall-att-result": true,
    eat_nonce: NONCE,
    submods: Object.fromEntries(names.map((n) => [n, ["DIGEST", ["SHA-256", bytesToHex(sha256(new TextEncoder().encode(gpu(n).jwt)))]]])),
  });

  it("passes when every GPU the platform lists has a passing token", () => {
    const checks = gpuVerdict(plat(["GPU-0", "GPU-1"]), { "GPU-0": gpu("GPU-0"), "GPU-1": gpu("GPU-1") }, NONCE);
    expect(checks.every((c) => c.status === "pass")).toBe(true);
  });

  it("fails when the per-GPU tokens were dropped", () => {
    const checks = gpuVerdict(plat(["GPU-0", "GPU-1"]), {}, NONCE);
    expect(checks.some((c) => c.status === "fail")).toBe(true);
  });

  it("fails when one listed GPU has no token", () => {
    const checks = gpuVerdict(plat(["GPU-0", "GPU-1"]), { "GPU-0": gpu("GPU-0") }, NONCE);
    expect(checks.filter((c) => c.status === "fail").map((c) => c.detail)).toEqual(["GPU-1: no GPU token"]);
  });

  it("fails when the platform lists no GPU", () => {
    const checks = gpuVerdict(plat([]), {}, NONCE);
    expect(checks.some((c) => c.status === "fail")).toBe(true);
  });
});

it("a node whose platform is out of date is noted, one that is up to date isn't", () => {
  expect(tcbNote("OutOfDate")).toEqual([{ id: "up-1t", status: "info", detail: "TCB OutOfDate" }]);
  expect(tcbNote("OutOfDateConfigurationNeeded")).toHaveLength(1);
  expect(tcbNote("UpToDate")).toEqual([]);
});
