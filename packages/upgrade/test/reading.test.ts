// What the dry run on a real city found dropped, and the city's reading of
// its archive (v02-<class>/<kind>), on a small made-up city with fresh keys: no real
// people. An event taken in from another platform keeps where it came from
// and who hosts it there; host lists and sign-up decisions come over; the
// reading names people by stand-ins, so it is the same whoever has upgraded.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Decisions, Events, HostLists, asTypeOf as readAsTypeOf, readEntry, standsFor } from "@pol/app-kit";
import { appId } from "@pol/device";
import { isType, randomSecretKey, secretKeySigner, type ValueMap } from "@pol/zu";
import { beforeAll, describe, expect, test } from "vitest";
import { type Conversion, convert } from "../src/convert.ts";
import { collect, type Line, withheld } from "../src/corpus.ts";
import { appIdOf, asBody, asKey, asTypeOf, defaultApps, isAsType, POL, POL_APPS, parseRoster, standIn } from "../src/records.ts";
import { type Entry, fingerprint, identityOf, signV3 } from "../src/v02.ts";

const T0 = 1_760_000_000_000;
const CITY = "c".repeat(64);
const CITY_DID = "did:zu:cccccccccccccccccccccccc";

interface Person {
  readonly signer: ReturnType<typeof secretKeySigner>;
  readonly id: string;
}
const person = (): Person => {
  const signer = secretKeySigner(randomSecretKey());
  return { signer, id: identityOf(`did:key:${signer.pub}`) };
};

let lines: Line[];
const ids: Record<string, string> = {};
let host: Person;
let robot: Person;
let cohost: Person;
let guest: Person;

beforeAll(async () => {
  host = person();
  robot = person();
  cohost = person();
  guest = person();
  lines = [];
  let clock = T0;
  const put = async (name: string, who: Person, type: string, body: unknown, links: string[] = []): Promise<string> => {
    clock += 60_000;
    const entry: Entry = { v: 3, type, by: who.id, key: `did:key:${who.signer.pub}`, deps: [], links, body, at: clock };
    const id = fingerprint(entry);
    ids[name] = id;
    lines.push({ tag: `polis:${CITY.slice(0, 16)}`, raw: JSON.stringify(await signV3(who.signer, entry)) });
    return id;
  };
  // Taken in from another platform, as V0.2's automatic intake signs one.
  const taken = await put("taken", robot, "ev/event", {
    polis: CITY,
    title: "外面的活动",
    start: T0 + 86_400_000,
    end: T0 + 90_000_000,
    tz: "UTC",
    src: { from: "sola", id: "1234", url: "https://example.org/e/1234", group: "一个组", host: "组长", seen: 1.5, gid: "77" },
    image: "https://example.org/cover.png",
    srcHosts: [
      { id: "9", name: "组长", image: "https://example.org/a.png", url: "https://example.org/u/9", own: true },
      { id: "9", name: "重复的", image: "", url: "" },
      { id: "", name: "  ", image: "", url: "" },
    ],
  });
  await put("taken-edit", robot, "ev/edit", { image: "https://example.org/cover2.png" }, [taken]);
  await put("taken-live", robot, "ev/state", { to: "live", from: "sola" }, [taken]);
  // The city's own: a cover address and hosts elsewhere mean nothing without a source.
  const own = await put("own", host, "ev/event", {
    polis: CITY,
    title: "城里的活动",
    start: T0 + 86_400_000,
    end: T0 + 90_000_000,
    tz: "UTC",
    image: "https://example.org/x.png",
    srcHosts: [{ id: "1", name: "某人", image: "", url: "" }],
    src: { from: "sola" },
  });
  await put("hosts", host, "ev/hosts", { hosts: [cohost.id] }, [own]);
  await put("ok-guest", host, "ev/ok", { ok: true }, [own, guest.id]);
  await put("no-guest", host, "ev/ok", { ok: false, why: "  名额满了  " }, [own, guest.id]);
  await put("no-cohost", host, "ev/ok", { ok: false, why: "长".repeat(201) }, [own, cohost.id]);
  await put("join-guest", guest, "ev/join", {}, [own]);
  await put("profile-guest", guest, "id/profile", { name: "客人" });
});

const corpus = () => collect(lines);

/** Everyone has upgraded: did:zu:<a letter>. */
function everyone(): (id: string) => string | undefined {
  const dids = new Map([host, robot, cohost, guest].map((p, i) => [p.id, `did:zu:${"defg"[i]?.repeat(24)}`]));
  return (id) => dids.get(id);
}

const planWith = (successor: (id: string) => string | undefined) =>
  convert(corpus(), { city: CITY, cityDid: CITY_DID, successor, withheld: withheld(corpus()) });

const one = (plan: ReturnType<typeof convert>, type: string, name: string): Conversion => {
  const c = plan.done.find((x) => x.type === type && x.from[0] === ids[name]);
  if (!c) throw new Error(`no ${type} from ${name}`);
  return c;
};

const fits = (schema: unknown, c: Conversion): boolean =>
  (schema as { parse: (held: unknown) => unknown }).parse({
    header: { type: c.type, by: "x", key: c.key, at: 1 },
    body: c.body,
    cid: { toString: () => "b" },
  }) !== undefined;

describe("events taken in from elsewhere", () => {
  test("keep where they came from, the hosts there, the cover there, and whom the state followed", () => {
    const ev = one(planWith(everyone()), "ev/event", "taken");
    expect(ev.body.src).toEqual({
      from: "sola",
      id: "1234",
      url: "https://example.org/e/1234",
      group: "一个组",
      host: "组长",
      gid: "77",
      seen: 2,
    });
    expect(ev.body.srcHosts).toEqual([
      { id: "9", name: "组长", image: "https://example.org/a.png", url: "https://example.org/u/9", own: true },
    ]);
    expect(ev.body.image).toBe("https://example.org/cover2.png");
    expect(ev.body).toMatchObject({ state: "live", stateFrom: "sola" });
    expect((ev.body.v02 as ValueMap).cut).toBeUndefined();
    expect(fits(Events, ev)).toBe(true);
  });

  test("an event of the city's own drops them, and says so", () => {
    const ev = one(planWith(everyone()), "ev/event", "own");
    expect(ev.body.src).toBeUndefined();
    expect(ev.body.srcHosts).toBeUndefined();
    expect(ev.body.image).toBeUndefined();
    expect((ev.body.v02 as ValueMap).cut).toEqual(["image", "src", "srcHosts"]);
  });
});

describe("host lists and decisions", () => {
  test("a host list comes over with its people's new DIDs, keyed by the event's ref", () => {
    const did = everyone();
    const plan = planWith(did);
    const list = one(plan, "ev/hosts", "hosts");
    expect(list.key).toBe(`${did(host.id)}~v02-${ids.own}`);
    expect(list.body).toMatchObject({ hosts: [did(cohost.id)] });
    expect(fits(HostLists, list)).toBe(true);
  });

  test("the latest decision about each person comes over; a reason V0.2 would not show is left out", () => {
    const did = everyone();
    const plan = planWith(did);
    const ref = `${did(host.id)}~v02-${ids.own}`;
    const no = one(plan, "ev/ok", "no-guest");
    expect(no.key).toBe(`${ref}~${did(guest.id)}`);
    expect(no.body).toMatchObject({ event: ref, who: did(guest.id), ok: false, why: "名额满了" });
    expect(fits(Decisions, no)).toBe(true);
    expect(plan.done.some((c) => c.from[0] === ids["ok-guest"])).toBe(false);
    expect(one(plan, "ev/ok", "no-cohost").body.why).toBeUndefined();
  });

  test("a decision about someone who has not upgraded waits for them", () => {
    const did = everyone();
    const plan = planWith((id) => (id === guest.id ? undefined : did(id)));
    expect(plan.waiting.find((w) => w.from[0] === ids["no-guest"])).toMatchObject({ type: "ev/ok", needs: [guest.id] });
  });
});

describe("the city's reading", () => {
  const reading = () => planWith(standIn);

  test("names every person by a stand-in, and nothing waits", () => {
    const plan = reading();
    expect(plan.waiting).toEqual([]);
    const join = one(plan, "ev/join", "join-guest");
    expect(join.key).toBe(`did:v02:${host.id}~v02-${ids.own}`);
    expect(one(plan, "ev/hosts", "hosts").body.hosts).toEqual([`did:v02:${cohost.id}`]);
    expect(plan.done.some((c) => c.type === "site/card" && c.author === guest.id)).toBe(true);
  });

  test("an entry says its type, key, author, time and sources, and for an event whether V0.2 listed it", () => {
    const plan = reading();
    const ev = one(plan, "ev/event", "taken");
    const listed = new Set([ids.taken as string]);
    expect(asBody(ev, listed)).toEqual({
      type: "ev/event",
      key: `v02-${ids.taken}`,
      author: robot.id,
      at: (ev.body.v02 as ValueMap).at,
      body: ev.body,
      from: [ids.taken],
      listed: true,
    });
    expect(asBody(one(plan, "ev/event", "own"), listed).listed).toBe(false);
    expect(asBody(ev).listed).toBe(false);
    expect("listed" in asBody(one(plan, "ev/join", "join-guest"), listed)).toBe(false);
  });

  test("an entry's type is its record's with v02- before the class, as the apps read it back", () => {
    const done = reading().done;
    expect(done.length).toBeGreaterThan(0);
    for (const c of done) {
      const type = asTypeOf(c.type);
      // The same type the readers ask for (packages/app-kit kinds/v02.ts), a type by specs/path.md, and it leads back.
      expect(type).toBe(readAsTypeOf(c.type));
      expect(isType(type)).toBe(true);
      expect(isAsType(type)).toBe(true);
      expect(standsFor(type)).toBe(c.type);
      const held = {
        cid: { toString: () => "b" },
        header: { type, by: CITY_DID, to: CITY_DID, key: asKey(c.author, c.type, c.key), at: 1 },
        body: asBody(c, new Set()),
      };
      expect(readEntry(held, CITY_DID)?.type).toBe(c.type);
      // Under any other reading's type, or the one type readings had before, the same body is not read.
      expect(readEntry({ ...held, header: { ...held.header, type: "v02/as" } }, CITY_DID)).toBeUndefined();
      expect(readEntry({ ...held, header: { ...held.header, type: "v02-x/y" } }, CITY_DID)).toBeUndefined();
    }
    expect(asTypeOf("ev/event")).toBe("v02-ev/event");
    for (const type of ["v02/record", "v02/roster", "v02/link", "v02/from", "v02/as"]) expect(isAsType(type)).toBe(false);
  });

  test("keys are the same on every run and differ between entries", () => {
    const keys = reading().done.map((c) => asKey(c.author, c.type, c.key));
    expect(new Set(keys).size).toBe(keys.length);
    expect(reading().done.map((c) => asKey(c.author, c.type, c.key))).toEqual(keys);
    expect(keys.every((k) => /^[0-9a-f]{64}$/.test(k))).toBe(true);
  });
});

describe("default apps", () => {
  test("the apps pol ships are the market's, and their IDs are the workshop's", () => {
    const market = join(import.meta.dirname, "..", "..", "..", "market");
    const names = readdirSync(market, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .flatMap((d) => {
        try {
          return [(JSON.parse(readFileSync(join(market, d.name, "package.json"), "utf8")) as { pol: { name: string } }).pol.name];
        } catch {
          return [];
        }
      })
      .sort();
    expect([...POL_APPS].sort()).toEqual(names);
    for (const name of POL_APPS) expect(appIdOf(POL, name)).toBe(appId("pol", name));
  });

  test("V0.2's defaults that pol ships, its own first; the rest are said", () => {
    expect(defaultApps({ builtin: ["archive", "hall", "events"], city: ["bulletin", "x0123456789ab", "events"] })).toEqual({
      names: ["archive", "events", "bulletin"],
      none: ["hall", "x0123456789ab"],
    });
  });

  test("the roster reads listed and defaults, and refuses what is not", () => {
    const base = { type: "sibian-os/roster", v: 1, city: CITY, at: 1, members: [] };
    const r = parseRoster({ ...base, listed: [ids.taken], defaults: { builtin: ["events"], city: [] } });
    expect([...(r.listed ?? [])]).toEqual([ids.taken]);
    expect(r.defaults).toEqual({ builtin: ["events"], city: [] });
    expect(parseRoster(base).listed).toBeUndefined();
    expect(() => parseRoster({ ...base, listed: ["no"] })).toThrow(/listed/);
    expect(() => parseRoster({ ...base, defaults: { builtin: ["Bad Name"], city: [] } })).toThrow(/defaults/);
  });
});
