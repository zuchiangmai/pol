import { checkUnit } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import { bodyCid, type Header, recordCid, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { namesUnit } from "../src/index.ts";

const CITY = "did:zu:city";
const ADA = "did:zu:ada";

function held(opts: {
  by?: string;
  to?: string;
  type: string;
  key: string;
  at: number;
  body?: ValueMap;
  prev?: HeldRecord[];
}): HeldRecord {
  const header: Header = {
    $type: "record",
    v: 1,
    by: opts.by ?? ADA,
    to: opts.to ?? CITY,
    type: opts.type,
    key: opts.key,
    at: opts.at,
    prev: (opts.prev ?? []).map((r) => r.cid),
    body: opts.body === undefined ? null : bodyCid(opts.body),
    pub: "zpub",
    sig: new Uint8Array(64),
  };
  return { cid: recordCid(header), header, body: opts.body };
}

test("namesUnit folds latest cards, avatars, handle changes, and retractions order-invariantly", () => {
  const unit = namesUnit(CITY);
  const BOB = "did:zu:bob";
  const records: HeldRecord[] = [
    held({ type: "site/card", key: "card", at: 100, body: { name: "旧名", bio: "", links: [] } }),
    held({
      type: "site/card",
      key: "card",
      at: 200,
      body: { name: "阿达", bio: "", links: [], avatar: { file: { hash: "bafkreiavatar1", mime: "image/webp", size: 42 } } },
    }),
    held({ by: ADA, type: "garden/name", key: "ada-old", at: 110, body: {} }),
    held({ by: ADA, type: "garden/name", key: "ada", at: 210, body: {} }),
    held({ by: BOB, type: "garden/name", key: "ada-old", at: 220, body: {} }),
    held({
      by: BOB,
      type: "site/card",
      key: "card",
      at: 230,
      body: { name: "", bio: "", links: [], avatar: { style: "notionists", seed: "BobSeed1" } },
    }),
  ];
  const unrelated: HeldRecord[] = [held({ type: "ev/event", key: "e1", at: 300, body: { title: "活动" } })];

  const book = checkUnit(unit, records, unrelated);
  expect(book.own.get(ADA)).toBe("阿达");
  expect(book.own.get(BOB)).toBeUndefined();
  expect(book.avatars.get(ADA)).toEqual({ file: { hash: "bafkreiavatar1", mime: "image/webp", size: 42 } });
  expect(book.avatars.get(BOB)).toEqual({ style: "notionists", seed: "BobSeed1" });
  expect(book.handles.get(ADA)).toBe("ada");
  expect(book.handles.get(BOB)).toBe("ada-old");
});

test("a handle claimed before its holder left the city is let go; it is theirs again only when claimed again", () => {
  const unit = namesUnit(CITY);
  const BOB = "did:zu:bob";
  const join = held({ type: "city/role", key: "j", at: 100, body: { who: ADA, kind: "resident", ok: true } });
  const admit = held({ by: CITY, type: "city/role", key: "a", at: 101, body: { who: ADA, kind: "resident", ok: true }, prev: [join] });
  const claim = held({ type: "garden/name", key: "ada", at: 150, body: {} });
  const leave = held({ type: "city/role", key: "l", at: 200, body: { who: ADA, kind: "resident", ok: false }, prev: [admit] });

  const gone = checkUnit(unit, [join, admit, claim, leave], []);
  expect(gone.handles.get(ADA)).toBeUndefined();
  expect(gone.byHandle.get("ada")).toBeUndefined();

  const taken = checkUnit(unit, [join, admit, claim, leave, held({ by: BOB, type: "garden/name", key: "ada", at: 250, body: {} })], []);
  expect(taken.byHandle.get("ada")).toBe(BOB);

  const again = checkUnit(unit, [join, admit, claim, leave, held({ type: "garden/name", key: "ada2", at: 300, body: {} })], []);
  expect(again.handles.get(ADA)).toBe("ada2");
});
