import { expect, test } from "vitest";
import { buildCityLlmsFullTxt, buildCityLlmsTxt } from "../src/aeo.ts";
import type { PublicIndex } from "../src/public-preview.ts";
import type { ActiveGardenSummary, SeoCityContext } from "../src/seo.ts";

const emptyIndex = {
  visibleEvents: [],
  eventCodes: new Map(),
  eventChannels: [],
  eventChannelCodes: new Map(),
  topicChannels: [],
  topicChannelCodes: new Map(),
  blocks: [],
  blockCodes: new Map(),
  plazaWorks: [],
  plazaWorkCodes: new Map(),
  materials: [],
  eventByRef: new Map(),
  blockByItemId: new Map(),
  blockByRef: new Map(),
} as unknown as PublicIndex;

const noBlob = async () => undefined;

function gardensOf(count: number): ActiveGardenSummary[] {
  return Array.from({ length: count }, (_, i) => {
    const n = String(i + 1).padStart(2, "0");
    return {
      handle: `creator-${n}`,
      did: `did:zu:creator${n}`,
      name: `Creator ${n}`,
      bio: `Published Garden site ${n}.`,
    };
  });
}

function cityWith(gardens: readonly ActiveGardenSummary[]): SeoCityContext {
  return {
    site: "https://city.example",
    cityName: "Harbor Commons",
    cityTagline: "Open research city",
    cityAbout: "Public directory.",
    now: 1_800_000_000_000,
    resolvePerson: (did) => ({ did }),
    activeGardens: () => gardens,
  };
}

function residentHandles(text: string): string[] {
  const section = /(?:^|\n)## Resident Creators\n([\s\S]*?)(?=\n## |\n---\n|$)/.exec(text)?.[1] ?? "";
  return [...section.matchAll(/\/@([a-z0-9-]+)\.md/g)].map((m) => m[1] ?? "");
}

test("city llms.txt and llms-full.txt list every active Garden site past the former 50-item cap", async () => {
  const gardens = gardensOf(60);
  const city = cityWith(gardens);
  const expected = gardens.map((g) => g.handle);

  const llms = await buildCityLlmsTxt(emptyIndex, city, noBlob);
  const full = await buildCityLlmsFullTxt(emptyIndex, city, noBlob);

  expect(residentHandles(llms)).toEqual(expected);
  expect(residentHandles(full)).toEqual(expected);
  expect(llms).toContain("https://city.example/@creator-51.md");
  expect(llms).toContain("https://city.example/@creator-60/llms.txt");
  expect(full).toContain("https://city.example/@creator-51.md");
  expect(full.startsWith(llms)).toBe(true);
  expect(Buffer.byteLength(llms, "utf8")).toBeLessThan(64 * 1024);
  expect(Buffer.byteLength(full, "utf8")).toBeLessThan(512 * 1024);
});
