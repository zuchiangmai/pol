// The cities the city's sheet finds and keeps (cities.ts): an address a
// person types read as a site, the sites an older page kept (carried into
// ctx.places once), the site a person came from, what a site's host says of
// its city, and the cities the city index finds by name. What the sheet does
// with them is the model's (state.test.ts) and the sheet's (sheet.test.tsx).

import { expect, test } from "vitest";
import { cameFrom, cityAtSite, knownCities, originOf, searchCities } from "../src/cities.ts";

const HERE = "https://polis.exe.xyz";
const INDEX = "https://plc.zuzalu.ink/cities";
/** A host that answers every request with this body. */
const answer = (body: unknown, ok = true) => (async () => ({ ok, json: async () => body })) as unknown as typeof fetch;
/** No way to any host: the device is offline. */
const down = (async () => {
  throw new TypeError("Failed to fetch");
}) as unknown as typeof fetch;

test("an address a person types is read as a site: a bare host is https, this computer is http", () => {
  expect(originOf("zuchiangmai.com")).toBe("https://zuchiangmai.com");
  expect(originOf(" https://zuchiangmai.com/events/x ")).toBe("https://zuchiangmai.com");
  expect(originOf("localhost:8993")).toBe("http://localhost:8993");
  expect(originOf("127.0.0.1:8993/app")).toBe("http://127.0.0.1:8993");
  for (const bad of ["", "not a site", "ftp://example.com", "zuchiangmai", "javascript:alert(1)"]) expect(originOf(bad)).toBeUndefined();
});

test("the sites an older page kept are read as it kept them, newest first; what does not read as the list is none", () => {
  const kept = new Map<string, string>();
  const storage = { getItem: (k: string) => kept.get(k) ?? null };
  kept.set(
    "pol.cities",
    JSON.stringify([
      { origin: "https://a.example", did: "did:zu:a", name: "A 城" },
      { origin: "https://b.example", name: "no DID" },
      { origin: "https://c.example", did: "did:zu:c", name: "c.example" },
    ]),
  );
  expect(knownCities(storage).map((x) => [x.origin, x.did, x.name])).toEqual([
    ["https://a.example", "did:zu:a", "A 城"],
    ["https://c.example", "did:zu:c", "c.example"],
  ]);
  kept.set("pol.cities", "{not json");
  expect(knownCities(storage)).toEqual([]);
  expect(knownCities(undefined)).toEqual([]);
});

test("the site a person came from, when the address says one", () => {
  expect(cameFrom(`?from=${encodeURIComponent(HERE)}`)).toBe(HERE);
  expect(cameFrom("?from=not%20a%20site")).toBeUndefined();
  expect(cameFrom("")).toBeUndefined();
});

test("a site is a city when its host's pol-city names one; its name, else the site's host name", async () => {
  expect(await cityAtSite("https://a.example", answer({ did: "did:zu:a", name: "A 城" }))).toEqual({
    origin: "https://a.example",
    did: "did:zu:a",
    name: "A 城",
  });
  expect((await cityAtSite("https://b.example", answer({ did: "did:zu:b", name: "" })))?.name).toBe("b.example");
  expect(await cityAtSite("https://c.example", answer({ name: "no did" }))).toBeUndefined();
  expect(await cityAtSite("https://d.example", answer({}, false))).toBeUndefined();
  expect(await cityAtSite("https://e.example", down)).toBeUndefined();
});

test("the city index finds cities by a name: its answers in its order, what was typed in the address it asks", async () => {
  const asked: string[] = [];
  const index = (async (url: string) => {
    asked.push(url);
    return {
      ok: true,
      json: async () => ({
        cities: [
          { did: "did:zu:t", name: "zutest", about: "测试城", origin: HERE, handle: "polis.exe.xyz" },
          { did: "did:zu:c", name: "Zuzalu ChiangMai", origin: "https://zuchiangmai.com" },
        ],
      }),
    };
  }) as unknown as typeof fetch;
  expect(await searchCities(INDEX, "zu 城", index)).toEqual([
    { did: "did:zu:t", name: "zutest", about: "测试城", origin: HERE, handle: "polis.exe.xyz" },
    { did: "did:zu:c", name: "Zuzalu ChiangMai", origin: "https://zuchiangmai.com" },
  ]);
  expect(asked).toEqual([`${INDEX}?q=zu%20%E5%9F%8E&limit=20`]);
});

test("an answer that names no DID or no site of its own is dropped; an index that answers no list gives no answer", async () => {
  const cities = [
    { did: "did:zu:a", name: "A 城", origin: "https://a.example" },
    { did: "zu:b", name: "no DID", origin: "https://b.example" },
    { did: "did:zu:c", name: "a page, not a site", origin: "https://c.example/city" },
    { did: "did:zu:d", name: "not the web", origin: "javascript:alert(1)" },
    { did: "did:zu:e", origin: "https://e.example" },
    "did:zu:f",
    null,
    { did: "did:zu:g", name: "", origin: "https://g.example", about: 3, handle: "" },
  ];
  expect(await searchCities(INDEX, "x", answer({ cities }))).toEqual([
    { did: "did:zu:a", name: "A 城", origin: "https://a.example" },
    { did: "did:zu:g", name: "g.example", origin: "https://g.example" },
  ]);
  expect(await searchCities(INDEX, "x", answer({ cities: "all" }))).toBeUndefined();
  expect(await searchCities(INDEX, "x", answer(null))).toBeUndefined();
  expect(await searchCities(INDEX, "x", answer({ cities }, false))).toBeUndefined();
  const garbled = (async () => ({
    ok: true,
    json: async () => {
      throw new SyntaxError("Unexpected token <");
    },
  })) as unknown as typeof fetch;
  expect(await searchCities(INDEX, "x", garbled)).toBeUndefined();
});

test("with no way to the city index (offline) a name finds nothing, and nothing goes wrong", async () => {
  expect(await searchCities(INDEX, "zutest", down)).toBeUndefined();
});
