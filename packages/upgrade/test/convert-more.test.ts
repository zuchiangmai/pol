// The V0.2 records V0.3 had no type for, carried as records of their own (convert-more.ts, zumind 0166): the live
// room read as V0.2's live.js reads it, numbers that are no integers written as text, and a city's history kept
// only for that city.

import { randomSecretKey, secretKeySigner } from "@pol/zu";
import { beforeAll, expect, test } from "vitest";
import { type Conversion, convert } from "../src/convert.ts";
import { zuValue } from "../src/convert-more.ts";
import { collect, type Line, withheld } from "../src/corpus.ts";
import { standIn } from "../src/records.ts";
import { type Entry, fingerprint, identityOf, signV3 } from "../src/v02.ts";

const T0 = 1_760_000_000_000;
const CITY_DID = "did:zu:cccccccccccccccccccccccc";

const person = () => {
  const signer = secretKeySigner(randomSecretKey());
  return { signer, id: identityOf(`did:key:${signer.pub}`) };
};
type Person = ReturnType<typeof person>;

let done: readonly Conversion[];
let city: string;
let other: string;
const ids: Record<string, string> = {};

beforeAll(async () => {
  const host = person();
  const guest = person();
  const lines: Line[] = [];
  let clock = T0;
  const put = async (name: string, who: Person, type: string, body: unknown, links: string[] = []): Promise<string> => {
    clock += 60_000;
    const entry: Entry = { v: 3, type, by: who.id, key: `did:key:${who.signer.pub}`, deps: [], links, body, at: clock };
    ids[name] = fingerprint(entry);
    lines.push({ tag: "polis:city", raw: JSON.stringify(await signV3(who.signer, entry)) });
    return ids[name] as string;
  };
  city = await put("found", host, "polis/found", { name: "本城" });
  other = await put("other-found", guest, "polis/found", { name: "别的城" });
  await put("join", guest, "polis/join", {}, [city]);
  await put("other-join", host, "polis/join", {}, [other]);
  const ev = await put("event", host, "ev/event", {
    polis: city,
    title: "开放麦",
    start: T0 + 86_400_000,
    end: T0 + 90_000_000,
    tz: "UTC",
  });
  const say = await put("say", guest, "live/say", { text: "说一句" }, [ev]);
  const ask = await put("ask", guest, "live/ask", { text: "问一句", named: true }, [ev]);
  await put("up", host, "live/up", {}, [ev, say]);
  await put("lean-none", host, "live/lean", { v: 0 }, [ev, ask]);
  await put("lean-taken-back", guest, "live/up", { off: true }, [ev, ask]);
  await put("mark-done", host, "live/mark", { to: "done" }, [ev, ask]);
  await put("mark-merge", host, "live/mark", { to: "merge" }, [ev, say]);
  await put("stage", host, "live/stage", { on: 1.5 }, [ev]);
  const corpus = collect(lines);
  done = convert(corpus, { city, cityDid: CITY_DID, successor: standIn, withheld: withheld(corpus), reading: true }).done;
});

const of = (type: string) => done.filter((c) => c.type === type);

test("thoughts and questions are live/say; a question says so", () => {
  expect(
    of("live/say")
      .map((c) => [c.body.text, c.body.ask ?? false])
      .sort(),
  ).toEqual([
    ["说一句", false],
    ["问一句", true],
  ]);
});

test("only a like is a lean: one taken back, or a lean V0.2 counts as none, is not", () => {
  expect(of("live/lean").map((c) => c.from[0])).toEqual([ids.up]);
});

test("a host's marks come over as they were; the ones that hide are live/hide too", () => {
  expect(
    of("live/mark")
      .map((c) => c.body.to)
      .sort(),
  ).toEqual(["done", "merge"]);
  expect(of("live/hide").map((c) => c.from[0])).toEqual([ids["mark-merge"]]);
});

test("a number that is no integer is written as text, and said", () => {
  const [stage] = of("live/stage");
  expect(stage?.body.on).toBe("1.5");
  expect((stage?.body.v02 as { cut?: string[] } | undefined)?.cut).toEqual(["numbers"]);
  const cut = new Set<string>();
  expect(zuValue({ a: [1, 2.5, "x", null] }, cut)).toEqual({ a: [1, "2.5", "x", null] });
  expect([...cut]).toEqual(["numbers"]);
});

test("the city's history is this city's only: its founding and what names it, not another V0.2 city's", () => {
  expect(of("polis/found").map((c) => c.from[0])).toEqual([city]);
  expect(of("polis/join").map((c) => c.from[0])).toEqual([ids.join]);
  expect(of("polis/join")[0]?.body.v02).toMatchObject({ links: [city] });
  expect(done.some((c) => c.from.includes(other))).toBe(false);
});
