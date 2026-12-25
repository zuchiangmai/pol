import {
  type PluginCatalogPayload,
  type PluginDescriptor,
  parsePluginCatalog,
  parsePluginDescriptor,
  WEB_PLATFORM_ABI,
} from "@pol/contract/market";
import { describe, expect, test } from "vitest";

function validDescriptor(overrides: Partial<PluginDescriptor> = {}): PluginDescriptor {
  const rev = "0123456789abcdef01234567";
  const modelEntry = `/assets/plugins/${rev}/@pol-market/clock/client.js`;
  const viewEntry = `/assets/plugins/${rev}/@pol-view/clock/client.js`;
  const lazyChunk = `/assets/plugins/${rev}/@pol-view/clock/client.panel.1.js`;
  return {
    abi: WEB_PLATFORM_ABI,
    name: "clock",
    rev,
    entries: {
      "@pol-market/clock": modelEntry,
      "@pol-view/clock": viewEntry,
    },
    external: {
      "@pol-market/clock": ["@pol/app-kit"],
      "@pol-view/clock": ["@pol/ui", "react"],
    },
    files: {
      [modelEntry]: { bytes: 128, integrity: "sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" },
      [viewEntry]: { bytes: 256, integrity: "sha256-BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=" },
      [lazyChunk]: { bytes: 64, integrity: "sha256-CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC=" },
    },
    lazy: [lazyChunk],
    shipped: {
      name: "clock",
      title: "Clock",
      summary: "Time zones",
      version: "0.1.0",
      category: "工具",
      icon: "p-clepsydra",
      color: "blue",
      default: false,
      for: [],
      desk: true,
      cid: "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku",
      grants: {},
      services: [],
      hasTile: true,
    },
    ...overrides,
  };
}

describe("PluginDescriptor and PluginCatalogPayload boundary validation", () => {
  test("exports WEB_PLATFORM_ABI = 1 and accepts a valid PluginDescriptor", () => {
    expect(WEB_PLATFORM_ABI).toBe(1);
    const input = validDescriptor();
    const parsed = parsePluginDescriptor(input);
    expect(parsed).toEqual(input);
  });

  test("accepts a model-only descriptor without @pol-view entry", () => {
    const rev = "abcdef0123456789abcdef01";
    const modelEntry = `/assets/plugins/${rev}/@pol-market/clock/client.js`;
    const input = validDescriptor({
      rev,
      entries: { "@pol-market/clock": modelEntry },
      external: { "@pol-market/clock": ["@pol/app-kit"] },
      files: { [modelEntry]: { bytes: 42, integrity: "sha256-DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD=" } },
      lazy: [],
    });
    expect(parsePluginDescriptor(input)).toEqual(input);
  });

  test("rejects invalid abi, name, or rev", () => {
    expect(parsePluginDescriptor(null)).toBeUndefined();
    expect(parsePluginDescriptor([])).toBeUndefined();
    expect(parsePluginDescriptor({ ...validDescriptor(), abi: 0 })).toBeUndefined();
    expect(parsePluginDescriptor({ ...validDescriptor(), abi: -1 })).toBeUndefined();
    expect(parsePluginDescriptor({ ...validDescriptor(), abi: 1.5 })).toBeUndefined();
    expect(parsePluginDescriptor({ ...validDescriptor(), name: "Clock" })).toBeUndefined();
    expect(parsePluginDescriptor({ ...validDescriptor(), name: "../clock" })).toBeUndefined();
    expect(parsePluginDescriptor({ ...validDescriptor(), rev: "short" })).toBeUndefined();
    expect(parsePluginDescriptor({ ...validDescriptor(), rev: "ABCDEF0123456789" })).toBeUndefined();
    expect(parsePluginDescriptor({ ...validDescriptor(), rev: "0123456789abcdefzzzz" })).toBeUndefined();
  });

  test("rejects invalid entry keys, non-plugin paths, traversal, and uncovered files", () => {
    const base = validDescriptor();
    const modelEntry = base.entries["@pol-market/clock"] ?? "";
    const viewEntry = base.entries["@pol-view/clock"] ?? "";
    expect(parsePluginDescriptor({ ...base, entries: { "@pol-view/clock": viewEntry } })).toBeUndefined();
    expect(
      parsePluginDescriptor({
        ...base,
        entries: {
          ...base.entries,
          "@pol-market/events": modelEntry,
        },
      }),
    ).toBeUndefined();
    expect(
      parsePluginDescriptor({
        ...base,
        entries: {
          "@pol-market/clock": "/assets/boot.js",
        },
        files: {
          "/assets/boot.js": { bytes: 10, integrity: "sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" },
        },
        lazy: [],
      }),
    ).toBeUndefined();
    expect(
      parsePluginDescriptor({
        ...base,
        files: {
          ...base.files,
          "/assets/plugins/../secret.js": { bytes: 10, integrity: "sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" },
        },
      }),
    ).toBeUndefined();
    expect(
      parsePluginDescriptor({
        ...base,
        files: {
          [modelEntry]: { bytes: 128, integrity: "sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" },
        },
      }),
    ).toBeUndefined();
    expect(
      parsePluginDescriptor({
        ...base,
        lazy: ["/assets/plugins/0123456789abcdef01234567/@pol-view/clock/missing.js"],
      }),
    ).toBeUndefined();
  });

  test("rejects bad file bytes, malformed sha256 integrity, or mismatched shipped.name", () => {
    const base = validDescriptor();
    const modelPath = base.entries["@pol-market/clock"] ?? "";
    expect(
      parsePluginDescriptor({
        ...base,
        files: {
          ...base.files,
          [modelPath]: { bytes: 0, integrity: "sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" },
        },
      }),
    ).toBeUndefined();
    expect(
      parsePluginDescriptor({
        ...base,
        files: {
          ...base.files,
          [modelPath]: { bytes: 128, integrity: "sha512-abc" },
        },
      }),
    ).toBeUndefined();
    expect(
      parsePluginDescriptor({
        ...base,
        shipped: { ...base.shipped, name: "events" },
      }),
    ).toBeUndefined();
  });

  test("parsePluginCatalog validates catalog payload, abi consistency, and unique plugin names", () => {
    const clock = validDescriptor();
    const payload: PluginCatalogPayload = {
      abi: WEB_PLATFORM_ABI,
      plugins: [clock],
    };
    expect(parsePluginCatalog(payload)).toEqual(payload);
    expect(parsePluginCatalog({ abi: 0, plugins: [clock] })).toBeUndefined();
    expect(parsePluginCatalog({ abi: 2, plugins: [clock] })).toBeUndefined();
    expect(parsePluginCatalog({ abi: WEB_PLATFORM_ABI, plugins: [clock, clock] })).toBeUndefined();
    expect(parsePluginCatalog({ abi: WEB_PLATFORM_ABI, plugins: [clock, { broken: true }] })).toBeUndefined();
  });
});
