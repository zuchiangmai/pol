// geo: Photon's answer read as V0.2 read it, the request with a fake fetch,
// and the provider's limits and cache. No call leaves this process.

import { expect, test } from "vitest";
import { Config, type Finder, geoProvider, photon, placesOf } from "../src/plugins/geo.ts";
import { SvcFailure } from "../src/svc.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ANA = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";

const config = (over: Partial<Config> = {}): Config => {
  const read = Config["~standard"].validate(over);
  if ("issues" in read && read.issues) throw new Error(String(read.issues[0]?.message));
  return (read as { value: Config }).value;
};
const words = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: unknown) => (e instanceof SvcFailure ? e.word : String(e)),
  );

const ANSWER = {
  features: [
    { properties: { name: "Nimman", street: "Nimmanhaemin Rd", housenumber: "9", city: "Chiang Mai", country: "Thailand" } },
    { properties: { name: "Nimman", street: "Nimmanhaemin Rd", housenumber: "9", city: "Chiang Mai", country: "thailand" } },
    { properties: { city: "Chiang Mai", state: "Chiang Mai", country: "Thailand" } },
    { properties: {} },
  ],
};

test("places: the name first, then street, district, city, region, country; repeats left out", () => {
  expect(placesOf(ANSWER)).toEqual([
    { label: "Nimman", place: "Nimman, 9 Nimmanhaemin Rd, Chiang Mai, Thailand" },
    { label: "Chiang Mai", place: "Chiang Mai, Thailand" },
  ]);
});

test("Photon: q, limit and a lang it knows; a failure is busy and not kept", async () => {
  const urls: string[] = [];
  let fail = true;
  const fetcher = (async (url: string) => {
    urls.push(url);
    if (fail) throw new TypeError("network down");
    return new Response(JSON.stringify(ANSWER));
  }) as typeof fetch;
  const p = geoProvider({ config: config(), finder: photon("https://photon.komoot.io/api/", 1000, fetcher), is: () => true });
  const as = { to: CITY };
  const down = await p.call("find", { q: "nimman" }, as).catch((e: SvcFailure) => e);
  expect([(down as SvcFailure).word, (down as SvcFailure).message]).toEqual(["busy", "cannot reach Photon"]);
  fail = false;
  expect(await p.call("find", { q: "  nimman ", lang: "en" }, as)).toEqual({ items: placesOf(ANSWER) });
  expect(urls[1]).toBe("https://photon.komoot.io/api/?q=nimman&limit=6&lang=en");
  await p.call("find", { q: "nimman", lang: "zh" }, as);
  expect(new URL(urls[2] as string).searchParams.has("lang")).toBe(false);
});

test("anyone may ask; 2 to 100 characters; a minute's allowance per asker, one shared by those without a statement", async () => {
  let asked = 0;
  const finder: Finder = async () => {
    asked++;
    return [];
  };
  const p = geoProvider({ config: config({ perMinute: 1, anonymousPerMinute: 2 }), finder, is: (_a, who) => who === "anyone" });
  expect(p.allows?.(undefined)).toBe(true);
  expect(await words(p.call("find", { q: "x" }, { to: CITY }))).toBe("bad");
  expect(await words(p.call("find", { q: "aa" }, { asker: ANA, to: CITY }))).toBe("ok");
  expect(await words(p.call("find", { q: "aa" }, { asker: ANA, to: CITY }))).toBe("ok"); // kept: not counted
  expect(await words(p.call("find", { q: "bb" }, { asker: ANA, to: CITY }))).toBe("full");
  expect(await words(p.call("find", { q: "cc" }, { to: CITY }))).toBe("ok");
  expect(await words(p.call("find", { q: "dd" }, { to: CITY }))).toBe("ok");
  expect(await words(p.call("find", { q: "ee" }, { to: CITY }))).toBe("full");
  expect(asked).toBe(3);
});
