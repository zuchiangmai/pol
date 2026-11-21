// Which health backend a page talks to, and the attestation key paired with it. Local only, as the other health tests.
import { HEALTH_ATT_KEYS, HEALTH_BACKEND, HEALTH_BACKEND_DEV, healthBackendFor } from "@pol/app-kit/health-backend";
import { describe, expect, it } from "vitest";
import { envConfig, PROD } from "../src/client/lib/health/config.ts";
import { v02Backend } from "../src/client/lib/net.ts";

describe("the health backend", () => {
  it("every site uses the development backend for now, with its attestation key", () => {
    for (const h of ["zuchiangmai.com", "www.zuchiangmai.com", "polis.exe.xyz", "localhost", ""])
      expect(healthBackendFor(h)).toBe(HEALTH_BACKEND_DEV);
    expect(HEALTH_BACKEND).toBe("https://api-dev-health.4seas.xyz");
    expect(PROD?.attKey?.length).toBe(32);
    expect(HEALTH_ATT_KEYS[HEALTH_BACKEND_DEV]).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
  it("both views use it, and VITE_HEALTH_BACKEND / VITE_HEALTH_ATT_KEY still move it", () => {
    expect(v02Backend({})).toBe(HEALTH_BACKEND_DEV);
    const k = "A".repeat(43);
    expect(envConfig({ VITE_HEALTH_BACKEND: "http://localhost:8787", VITE_HEALTH_ATT_KEY: k })?.attKey?.length).toBe(32);
    expect(envConfig({ VITE_HEALTH_BACKEND: "http://localhost:8787" })?.attKey).toBeNull();
    expect(envConfig({ VITE_HEALTH_BACKEND: HEALTH_BACKEND_DEV })?.attKey?.length).toBe(32);
  });
});
