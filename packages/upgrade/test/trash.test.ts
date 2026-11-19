// Events the city's reviewers deleted in V0.2 (polis/trash) stay deleted: V0.2
// showed them nowhere, so their authors do not sign them again in V0.3, and
// sign-ups and reviews of them do not come over either. A small made-up city
// with fresh keys: no real people.

import { randomSecretKey, secretKeySigner } from "@pol/zu";
import { beforeAll, describe, expect, test } from "vitest";
import { type ConvertContext, convert } from "../src/convert.ts";
import { collect, type Line, withheld } from "../src/corpus.ts";
import { whileBusy } from "../src/host.ts";
import { parseRoster } from "../src/records.ts";
import { type Entry, fingerprint, identityOf, signV3 } from "../src/v02.ts";

const T0 = 1_760_000_000_000;
const CITY = "a".repeat(64);
const CITY_DID = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";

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
let coordinator: Person;
let visitor: Person;
let resident: Person;

beforeAll(async () => {
  host = person();
  coordinator = person();
  visitor = person();
  resident = person();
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
  const event = (name: string) => put(name, host, "ev/event", { polis: CITY, title: name, start: T0 + 86_400_000, tz: "UTC" });
  const deleted = await event("deleted");
  const restored = await event("restored");
  const byVisitor = await event("by-visitor");
  await event("untouched");
  await put("trash-deleted", coordinator, "polis/trash", { on: true }, [CITY, deleted]);
  await put("trash-restored", coordinator, "polis/trash", { on: true }, [CITY, restored]);
  await put("restore-restored", coordinator, "polis/trash", { on: false }, [CITY, restored]);
  // V0.2 does not count this one: the visitor could not review.
  await put("trash-by-visitor", visitor, "polis/trash", { on: true }, [CITY, byVisitor]);
  await put("join-deleted", resident, "ev/join", {}, [deleted]);
  await put("join-restored", resident, "ev/join", {}, [restored]);
  await put("review-deleted", coordinator, "polis/review", { ok: true }, [CITY, deleted]);
});

const everyone = (): Map<string, string> =>
  new Map([host, coordinator, visitor, resident].map((p, i) => [p.id, `did:zu:${"bcde"[i]?.repeat(24)}`]));

const planWith = (trashed?: ReadonlySet<string>) => {
  const corpus = collect(lines);
  const dids = everyone();
  const ctx: ConvertContext = {
    city: CITY,
    cityDid: CITY_DID,
    successor: (id) => dids.get(id),
    withheld: withheld(corpus),
    ...(trashed ? { trashed } : {}),
  };
  return convert(corpus, ctx);
};
const titles = (plan: ReturnType<typeof convert>): string[] =>
  plan.done
    .filter((c) => c.type === "ev/event")
    .map((c) => c.body.title as string)
    .sort();

describe("with V0.2's own verdict (the roster's trashed)", () => {
  test("the roster reads it, and only V0.2 ids", () => {
    const base = { type: "sibian-os/roster", v: 1, city: CITY, at: T0, members: [] };
    expect(parseRoster({ ...base, trashed: [ids.deleted] }).trashed).toEqual(new Set([ids.deleted]));
    expect(parseRoster(base).trashed).toBeUndefined();
    expect(() => parseRoster({ ...base, trashed: ["not an id"] })).toThrow(/trashed/);
  });

  test("a deleted event is not signed again; a restored one is, and so is one V0.2 did not count as deleted", () => {
    const plan = planWith(new Set([ids.deleted as string]));
    expect(titles(plan)).toEqual(["by-visitor", "restored", "untouched"]);
  });

  test("what names a deleted event does not come over, nor waits for it", () => {
    const plan = planWith(new Set([ids.deleted as string]));
    const from = (type: string) => plan.done.filter((c) => c.type === type).map((c) => c.from[0]);
    expect(from("ev/join")).toEqual([ids["join-restored"]]);
    expect(from("ev/review")).toEqual([]);
    expect(plan.waiting).toEqual([]);
  });
});

describe("without it (a roster exported before it was)", () => {
  test("an event whose latest polis/trash says on is left out, whoever signed it; a restored one comes over", () => {
    expect(titles(planWith())).toEqual(["restored", "untouched"]);
  });
});

describe("archiving when the host is busy for a moment", () => {
  test("what the host was too busy to take is offered again, and only that", async () => {
    const offered: string[][] = [];
    let busyOnce = true;
    const words = await whileBusy(
      ["a", "b", "c"],
      async (items) => {
        offered.push([...items]);
        return items.map((x) => {
          if (x === "b" && busyOnce) {
            busyOnce = false;
            return "busy";
          }
          return "ok";
        });
      },
      async () => {},
    );
    expect(words).toEqual(["ok", "ok", "ok"]);
    expect(offered).toEqual([["a", "b", "c"], ["b"]]);
  });

  test("a host that stays busy is given up on after a few tries, and says so", async () => {
    let calls = 0;
    const words = await whileBusy(
      ["a", "b"],
      async (items) => {
        calls++;
        return items.map((x) => (x === "a" ? "busy" : "ok"));
      },
      async () => {},
    );
    expect(words).toEqual(["busy", "ok"]);
    expect(calls).toBe(4);
  });
});
