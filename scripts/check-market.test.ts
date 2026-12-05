import { RESERVED_NAMES } from "@pol/contract/market";
import { APP_ART, APP_ICONS } from "@pol/device";
import { describe, expect, test } from "vitest";
import { checkBuiltInIcon, checkMarketManifest, requiredCityServicesOf } from "./check-market.ts";

describe("check-market static manifest and optional svc.* rules", () => {
  test("extracts required svc.* from array, required/optional, and object forms while allowing optional svc.*", () => {
    expect(requiredCityServicesOf(["store", "svc.mail"])).toEqual(["svc.mail"]);
    expect(requiredCityServicesOf({ required: ["store", "svc.mail"], optional: ["svc.media"] })).toEqual(["svc.mail"]);
    expect(requiredCityServicesOf({ required: ["store"], optional: ["svc.media"] })).toEqual([]);
    expect(requiredCityServicesOf({ store: true, "svc.mail": { required: true }, "svc.media": { required: false } })).toEqual(["svc.mail"]);
  });

  test("rejects RESERVED_NAMES, long summaries, invalid category/color, and required svc.*", () => {
    const valid = {
      name: "demo-app",
      title: "Demo",
      summary: "Short city demo summary",
      category: "工具",
      icon: APP_ICONS[0] ?? "note",
      color: "blue",
      for: ["resident"] as const,
    };
    expect(checkMarketManifest(valid, { required: ["store"], optional: ["svc.mail"] })).toEqual([]);

    const reservedName = [...RESERVED_NAMES][0] ?? "settings";
    const bad = checkMarketManifest(
      {
        name: reservedName,
        title: "Reserved",
        summary: "a".repeat(41),
        category: "UnknownCat",
        icon: APP_ICONS[0] ?? "note",
        color: "neon-pink",
        for: ["resident"] as const,
      },
      ["store", "svc.mail"],
    );
    expect(bad.some((p) => p.includes("RESERVED_NAMES"))).toBe(true);
    expect(bad.some((p) => p.includes("maximum is 40"))).toBe(true);
    expect(bad.some((p) => p.includes("category"))).toBe(true);
    expect(bad.some((p) => p.includes("color"))).toBe(true);
    expect(bad.some((p) => p.includes("svc.mail") && p.includes("inject.optional"))).toBe(true);
  });

  test("enforces unique APP_ART pictures excluding home marks for built-in market apps", () => {
    const art = APP_ART.find((p) => p !== "p-passport" && p !== "p-pithos") ?? "p-scroll";
    const all = new Map([
      ["bulletin", art],
      ["polls", art],
    ]);
    expect(checkBuiltInIcon("polls", art, all)).toEqual([expect.stringContaining("collides with built-in market app(s) [bulletin]")]);
    expect(checkBuiltInIcon("polls", "p-passport", new Map())).toEqual([expect.stringContaining("reserved for home built-in apps")]);
    expect(checkBuiltInIcon("polls", APP_ICONS[0] ?? "note", new Map())).toEqual([expect.stringContaining("not in APP_ART")]);
    expect(checkBuiltInIcon("polls", art, new Map([["polls", art]]))).toEqual([]);
  });
});
