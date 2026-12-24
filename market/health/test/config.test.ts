import { describe, expect, it, vi } from "vitest";
import { envConfig } from "../src/client/lib/health/config.ts";

describe("health config", () => {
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
  });

  it("leaves out settings with a malformed lab key, and says so", () => {
    const good = "did:key:z6MkvDqGT54cXesYGvABpF1UapVNwjCqRcafi4Px6Thv5T3Z";
    const base = { VITE_HEALTH_BACKEND: "http://localhost:8787" };
    expect(envConfig({ ...base, VITE_HEALTH_LAB_KEYS: `${good}:lab` })?.labKeys).toHaveLength(1);
    const mangled = "did:key:z6mkvdqgt54cxesygvabpf1uapvnwjcqrcafi4px6thv5t3zab";
    const bad = [mangled, `${good.replace("z6Mk", "z6Nk")}:lab`, `${good.slice(0, -3)}:lab`, `${good}:lab,${mangled}`];
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const v of bad) expect(envConfig({ ...base, VITE_HEALTH_LAB_KEYS: v }), v).toBeNull();
    expect(spy.mock.calls[0]?.[0]).toContain("the built-in service is used");
    spy.mockRestore();
  });
});
