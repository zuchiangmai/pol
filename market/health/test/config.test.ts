import { describe, expect, it, vi } from "vitest";
import { DEV, envConfig, healthConfig, isConfigured, PROD } from "../src/client/lib/health/config.ts";

describe("health config", () => {
  it("derives aud from the backend address, port included", () => {
    expect(DEV.aud).toBe("localhost:8787");
  });
  it("is not ready until there is at least one lab key, so nothing is requested and nothing is dropped", () => {
    expect(isConfigured(DEV)).toBe(false);
    expect(isConfigured(null)).toBe(false);
    expect(isConfigured({ ...DEV, labKeys: [{ key: "did:key:z6Mkx", may: ["lab"] }] })).toBe(true);
  });
  it("production is built into the code, so deployment needs no environment variables", () => {
    expect(isConfigured(PROD)).toBe(true);
    expect(PROD?.base).toMatch(/^https:\/\//);
    expect(healthConfig(false, {})).toBe(PROD);
    expect(healthConfig(true, {})).toBe(DEV);
  });

  it("takes the backend and the lab keys from build-time env variables, in dev and in production builds alike", () => {
    const env = {
      VITE_HEALTH_BACKEND: "https://health.example.com/",
      VITE_HEALTH_LAB_KEYS:
        "did:key:z6MkvDqGT54cXesYGvABpF1UapVNwjCqRcafi4Px6Thv5T3Z:lab, did:key:z6MkwVDfCg9LbbY6xjH3EZk8YSFQZujV5Y4y1ZWeER9tDiN3:room;did:key:z6MkixsGj3MVGKMug2VMC2JbtzX3UjaAcfRs7G1RjbSnZJaH:lab+room",
    };
    expect(envConfig(env)).toEqual({
      base: "https://health.example.com",
      aud: "health.example.com",
      attKey: null,
      labKeys: [
        { key: "did:key:z6MkvDqGT54cXesYGvABpF1UapVNwjCqRcafi4Px6Thv5T3Z", may: ["lab"] },
        { key: "did:key:z6MkwVDfCg9LbbY6xjH3EZk8YSFQZujV5Y4y1ZWeER9tDiN3", may: ["room"] },
        { key: "did:key:z6MkixsGj3MVGKMug2VMC2JbtzX3UjaAcfRs7G1RjbSnZJaH", may: ["lab", "room"] },
      ],
    });
    expect(healthConfig(false, env)?.aud).toBe("health.example.com");
    expect(isConfigured(healthConfig(true, env))).toBe(true);
  });

  it("ignores env that is missing, malformed, or has a key with no usable kind", () => {
    expect(envConfig({})).toBeNull();
    expect(envConfig({ VITE_HEALTH_BACKEND: "not a url" })).toBeNull();
    expect(
      envConfig({
        VITE_HEALTH_BACKEND: "http://localhost:8787",
        VITE_HEALTH_LAB_KEYS: "did:key:z6MkvDqGT54cXesYGvABpF1UapVNwjCqRcafi4Px6Thv5T3Z:other,nonsense",
      }),
    ).toBeNull();
    expect(healthConfig(true, {})).toBe(DEV);
  });

  it("treats a malformed lab key as an unconfigured build, so nothing is polled and no result can be dropped for it", () => {
    const good = "did:key:z6MkvDqGT54cXesYGvABpF1UapVNwjCqRcafi4Px6Thv5T3Z";
    const base = { VITE_HEALTH_BACKEND: "http://localhost:8787" };
    expect(envConfig({ ...base, VITE_HEALTH_LAB_KEYS: `${good}:lab` })?.labKeys).toHaveLength(1);
    /* zsh 把 "$DID:lab" 里的 :l 当成小写修饰符：公钥被小写、:lab 变成 ab。原样的那一串 */
    const mangled = "did:key:z6mkvdqgt54cxesygvabpf1uapvnwjcqrcafi4px6thv5t3zab";
    const bad = [mangled, `${good.replace("z6Mk", "z6Nk")}:lab`, `${good.slice(0, -3)}:lab`, `${good}:lab,${mangled}`];
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const v of bad) expect(envConfig({ ...base, VITE_HEALTH_LAB_KEYS: v }), v).toBeNull();
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it("a backend with no lab keys is not enough to register: the identity page would otherwise show a working code and never receive anything", () => {
    expect(isConfigured(envConfig({ VITE_HEALTH_BACKEND: "http://localhost:8787" }))).toBe(false);
  });

  it("returns the same object every time for the same env, so React hooks that depend on it do not re-run on every render", () => {
    const env = {
      VITE_HEALTH_BACKEND: "http://localhost:8787",
      VITE_HEALTH_LAB_KEYS: "did:key:z6MkvDqGT54cXesYGvABpF1UapVNwjCqRcafi4Px6Thv5T3Z:lab",
    };
    expect(healthConfig(false, env)).toBe(healthConfig(false, { ...env }));
    expect(healthConfig(true, {})).toBe(healthConfig(true, {}));
  });
});
