// V0.2's Social Layer setup on upgrading (convert-sola.ts), on a small
// made-up city with fresh keys: each setting V0.2 counted is signed again by
// its own signer in market/sola's shapes, the city's DID taking the V0.2
// server's key; nothing of it is in the city's reading; and the skips the
// city signs itself for what V0.2's reviewers deleted or skipped.

import { randomSecretKey, secretKeySigner } from "@pol/zu";
import { beforeAll, describe, expect, test } from "vitest";
// The app's own shapes: what the converted bodies must fit.
import { Accounts, Autos, Binds, Follows, Picks, Rules, Skips } from "../../../market/sola/src/records.ts";
import { type Conversion, type ConvertContext, convert } from "../src/convert.ts";
import { citySkips, SOLA_WRITES } from "../src/convert-sola.ts";
import { type Corpus, collect, type Line, withheld } from "../src/corpus.ts";
import { WRITES } from "../src/device.ts";
import { parseRoster, standIn } from "../src/records.ts";
import { type Entry, identityOf, signV3 } from "../src/v02.ts";
import { SERVER_KEY, type SolaCity, solaCity, T0 } from "./sola-city.ts";

const CITY_DID = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";

let made: SolaCity;
let lines: Line[];
let corpus: Corpus;
let city: string;
let ids: Record<string, string>;
let who: SolaCity["who"];

beforeAll(async () => {
  made = await solaCity();
  ({ lines, city, ids, who } = made);
  corpus = collect(lines);
});

/** Everyone upgraded: each V0.2 identity has a DID. */
const ctxOf = (over: Partial<ConvertContext> = {}): ConvertContext => ({
  city,
  cityDid: CITY_DID,
  successor: (id) => `did:zu:${id.slice(0, 24).replace(/[^a-z2-7]/g, "a")}`,
  withheld: withheld(corpus),
  ...over,
});
const sola = (done: readonly Conversion[]): Conversion[] => done.filter((x) => x.type.startsWith("sola/"));
const one = (done: readonly Conversion[], type: string): Conversion => {
  const found = done.filter((x) => x.type === type);
  expect(found, type).toHaveLength(1);
  return found[0] as Conversion;
};

describe("Social Layer settings, signed again by their signers", () => {
  test("the grant: the newest, by its own signer, naming the V0.3 city; the V0.2 server's address is said to be cut", () => {
    const { done } = convert(corpus, ctxOf());
    const auto = one(done, "sola/auto");
    expect(auto.author).toBe(who.b);
    expect(auto.key).toBe("g77");
    expect(auto.from).toEqual([ids.grant]);
    expect(auto.body).toEqual({
      name: "builders",
      nickname: "Builders",
      on: true,
      key: CITY_DID,
      since: "2026-11-02",
      weekly: false,
      tags: ["dev"],
      v02: { id: ids.grant, at: expect.any(Number), cut: ["host"] },
    });
    // The other coordinator's older grant is not signed again: it no longer counted in V0.2.
    expect(convert(corpus, ctxOf(), who.a).done.some((x) => x.type === "sola/auto")).toBe(false);
  });

  test("follow, rule, bind: the one V0.2 counted; what does not fit is cut and said", () => {
    const { done } = convert(corpus, ctxOf());
    const follow = one(done, "sola/follow");
    expect([follow.author, follow.key, follow.from]).toEqual([who.a, "g77", [ids.follow]]);
    expect(follow.body).toMatchObject({ name: "builders", nickname: "Builders", on: true, tags: ["ok"], v02: { cut: ["tags"] } });
    const rule = one(done, "sola/rule");
    expect([rule.author, rule.key]).toEqual([who.b, "rule"]);
    expect(rule.body).toMatchObject({
      policy: "auto",
      kind: "other",
      venues: [
        { place: "hall", id: "v1", name: "Hall" },
        { place: "yard", id: "v2", name: "" },
      ],
    });
    const bind = one(done, "sola/bind");
    expect([bind.author, bind.key]).toEqual([who.a, "bind"]);
    expect(bind.body).toMatchObject({
      group: "g77",
      on: true,
      nickname: "Builders",
      account: { id: "acc1", name: "City" },
      v02: { cut: ["via"] },
    });
  });

  test("picks name the event by its V0.3 ref, each side its own; skips one per id; the account names the resident's DID", () => {
    const ctx = ctxOf();
    const { done } = convert(corpus, ctx);
    const ref = `${ctx.successor(who.r as string)}~v02-${ids.event}`;
    const picks = done.filter((x) => x.type === "sola/pick");
    expect(picks.map((p) => [p.author, p.key, p.body.send])).toEqual(
      [
        [who.c, ref, true],
        [who.r, ref, false],
      ].sort((x, y) => (x[0] as string).localeCompare(y[0] as string)),
    );
    expect(picks.find((p) => p.author === who.c)?.body).toMatchObject({ venue: "v1", kind: "talk" });
    expect(
      done
        .filter((x) => x.type === "sola/skip")
        .map((x) => x.key)
        .sort(),
    ).toEqual(["s1", "s2"]);
    expect(one(done, "sola/account").body).toMatchObject({ from: "Social Layer", who: ctx.successor(who.r as string), on: true });
  });

  test("what names someone not upgraded waits for them", () => {
    const ctx = ctxOf({ successor: (id) => (id === who.r ? undefined : `did:zu:${"b".repeat(24)}`) });
    const plan = convert(corpus, ctx, who.c);
    expect(plan.done.filter((x) => x.type === "sola/pick" || x.type === "sola/account")).toEqual([]);
    expect(plan.waiting.filter((x) => x.type.startsWith("sola/")).map((x) => [x.type, x.needs])).toEqual([
      ["sola/account", [who.r]],
      ["sola/pick", [who.r]],
    ]);
  });

  test("with V0.2's own verdict, exactly what it counted: a record it did not count is not signed again", () => {
    // Say V0.2 counted the first coordinator's rule (the second was out of office when signing).
    const counted = new Set([ids.follow, ids.bind, ids.ruleA, ids.grant, ids.pickCity, ids.skip, ids.account] as string[]);
    const { done } = convert(corpus, ctxOf({ sola: counted }));
    expect(one(done, "sola/rule").author).toBe(who.a);
    expect(one(done, "sola/rule").body).toMatchObject({ policy: "pick", kind: "talk" });
    expect(done.filter((x) => x.type === "sola/pick").map((x) => x.author)).toEqual([who.c]);
  });

  test("every body fits market/sola's type, and the device's upgrade row may write each type", () => {
    const types: Record<string, { fits: (b: unknown) => boolean }> = {
      "sola/auto": Autos,
      "sola/follow": Follows,
      "sola/rule": Rules,
      "sola/bind": Binds,
      "sola/pick": Picks,
      "sola/skip": Skips,
      "sola/account": Accounts,
    };
    const all = sola(convert(corpus, ctxOf()).done);
    expect(new Set(all.map((x) => x.type))).toEqual(new Set(Object.keys(types)));
    for (const x of all) {
      expect(x.to).toBe(CITY_DID);
      expect(types[x.type]?.fits(x.body), `${x.type} ${JSON.stringify(x.body)}`).toBe(true);
    }
    for (const t of SOLA_WRITES) expect(WRITES).toContain(t);
    // Every type the conversion makes, Social Layer's or not.
    for (const t of new Set(convert(corpus, ctxOf()).done.map((x) => x.type))) expect(WRITES).toContain(t);
  });

  test("the city's reading has none of them: an archived grant never turns the intake on", () => {
    const { done } = convert(corpus, ctxOf({ successor: standIn, reading: true }));
    expect(sola(done)).toEqual([]);
    expect(done.some((x) => x.type === "ev/event")).toBe(true);
  });

  test("an intake grant V0.2 would not count as on (no start day) comes over off", async () => {
    const signer = secretKeySigner(randomSecretKey());
    const by = identityOf(`did:key:${signer.pub}`);
    const entry: Entry = {
      v: 3,
      type: "polis/sola",
      by,
      key: `did:key:${signer.pub}`,
      deps: [],
      links: [city, SERVER_KEY],
      body: { group: { id: "g88", name: "other" }, on: true, key: SERVER_KEY, since: "soon" },
      at: T0 + 10 * 86_400_000,
    };
    const extra = collect([...lines, { tag: "polis", raw: JSON.stringify(await signV3(signer, entry)) }]);
    const auto = convert(extra, { ...ctxOf(), withheld: withheld(extra) }, by).done.find((x) => x.type === "sola/auto");
    expect(auto?.body).toMatchObject({ on: false, name: "other", nickname: "other" });
    expect(auto?.body).not.toHaveProperty("key");
  });
});

describe("the city's own skips", () => {
  test("deleted ones from the roster's trashed (with the rest of the series), skipped ones by their ids; once each", () => {
    const skips = citySkips(corpus, { city, trashed: new Set([ids.taken as string]) });
    expect(skips.map((x) => [x.key, x.why])).toEqual([
      ["s1", "skipped"],
      ["s2", "skipped"],
      ["s3", "deleted"],
    ]);
    expect(skips.find((x) => x.key === "s3")?.body).toEqual({ v02: { id: ids.taken, at: expect.any(Number) }, series: "ser1" });
    for (const x of skips) expect(Skips.fits(x.body)).toBe(true);
    // The same data gives the same skips.
    expect(citySkips(corpus, { city, trashed: new Set([ids.taken as string]) })).toEqual(skips);
  });

  test("without the roster's verdicts: deleted by the newest polis/trash, every skip; with them, only what V0.2 counted", () => {
    expect(citySkips(corpus, { city }).map((x) => x.key)).toEqual(["s1", "s2", "s3"]);
    // V0.2 restored nothing and counted no skip (say its signer was out of office then): only the deletion.
    expect(citySkips(corpus, { city, trashed: new Set([ids.taken as string]), sola: new Set() }).map((x) => x.key)).toEqual(["s3"]);
    expect(citySkips(corpus, { city, trashed: new Set(), sola: new Set() })).toEqual([]);
  });

  test("the roster's sola reads back; anything but V0.2 ids is refused", () => {
    const base = { type: "sibian-os/roster", v: 1, city, at: T0, members: [] };
    expect(parseRoster({ ...base, sola: [ids.grant] }).sola).toEqual(new Set([ids.grant]));
    expect(parseRoster(base).sola).toBeUndefined();
    expect(() => parseRoster({ ...base, sola: ["g77"] })).toThrow(/sola/);
  });
});
