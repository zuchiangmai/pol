import { expect, test } from "vitest";
import { withCityName } from "../src/client/lib/city-name.ts";
import type { Archive } from "../src/model.ts";

const base = (name: string): Archive =>
  ({
    read: true,
    me: "",
    here: { id: "did:zu:city", name, member: false, steward: false },
    residents: [],
    chans: new Map(),
    blocks: new Map(),
    conns: new Map(),
    comments: new Map(),
    cities: new Map([["did:zu:city", { id: "did:zu:city", name, members: new Set<string>(), coordinators: new Set<string>() }]]),
    tapes: new Map(),
    dests: [],
    ai: "",
    cards: false,
  }) satisfies Archive;

test("the shell's name for the city wins over the stand-in the page started with", () => {
  const w = withCityName(base("本城"), "ZuChiangMai", "This city");
  expect(w.here?.name).toBe("ZuChiangMai");
  expect(w.cities.get("did:zu:city")?.name).toBe("ZuChiangMai");
});

test("with no name anywhere the stand-in is said in the person's language", () => {
  expect(withCityName(base("本城"), "", "This city").here?.name).toBe("This city");
  expect(withCityName(base(""), "本城", "This city").here?.name).toBe("This city");
});

test("a real name the page already has stays, and the snapshot is the same object", () => {
  const w = base("ZuChiangMai");
  expect(withCityName(w, "", "This city")).toBe(w);
  expect(withCityName(w, "ZuChiangMai", "This city")).toBe(w);
});

test("no city, no change", () => {
  const w: Archive = { ...base("x"), here: null };
  expect(withCityName(w, "ZuChiangMai", "This city")).toBe(w);
});
