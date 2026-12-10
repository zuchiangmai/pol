import { claimCode, SEAT_ASSIGN_TYPE, SEAT_CLAIM_TYPE, SEAT_RELEASE_TYPE, seatDid, seatInviteKey, seatKey, seatLock } from "@pol/app-kit";
import { checkUnit } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import { bodyCid, type Header, INVITE_TYPE, recordCid, sha256, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { namesUnit } from "../src/index.ts";

const CITY = "did:zu:city";
const ADA = "did:zu:ada";

function held(opts: { by?: string; to?: string; type: string; key: string; at: number; body?: ValueMap; prev?: HeldRecord[] }): HeldRecord {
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

test("namesUnit folds reserved seat pre-filled cards, handles, assignments, releases, and departures order-invariantly", () => {
  const unit = namesUnit(CITY);
  const BOB = "did:zu:bob";
  const secret = new Uint8Array(16).fill(4);
  const joinAda = held({ by: ADA, type: "city/role", key: "j", at: 50, body: { who: ADA, kind: "resident", ok: true } });
  const admitAda = held({ by: CITY, type: "city/role", key: "a", at: 51, body: { who: ADA, kind: "resident", ok: true }, prev: [joinAda] });
  const coordAda = held({
    by: CITY,
    type: "city/role",
    key: "c",
    at: 52,
    body: { who: ADA, kind: "coordinator", ok: true },
    prev: [admitAda],
  });
  const invite = held({
    by: ADA,
    type: INVITE_TYPE,
    key: seatInviteKey("speaker"),
    at: 100,
    body: { hash: sha256(secret), seat: seatLock(secret), until: 20_000 },
  });
  const cidText = invite.cid.toString();
  const standIn = seatDid(cidText);
  const preCard = held({
    by: ADA,
    type: "site/card",
    key: seatKey(cidText, "card"),
    at: 110,
    body: { name: "Keynote Speaker", bio: "", links: [], avatar: { style: "notionists", seed: "Spk1" } },
  });

  const openBook = checkUnit(unit, [joinAda, admitAda, coordAda, invite, preCard], []);
  expect(openBook.own.get(standIn)).toBe("Keynote Speaker");
  expect(openBook.avatars.get(standIn)).toEqual({ style: "notionists", seed: "Spk1" });
  expect(openBook.handles.get(standIn)).toBe("speaker");
  expect(openBook.byHandle.get("speaker")).toBe(standIn);

  const assign = held({ by: ADA, type: SEAT_ASSIGN_TYPE, key: cidText, at: 200, body: { did: BOB } });
  const boundBook = checkUnit(unit, [joinAda, admitAda, coordAda, invite, preCard, assign], []);
  expect(boundBook.own.get(BOB)).toBe("Keynote Speaker");
  expect(boundBook.handles.get(BOB)).toBe("speaker");
  expect(boundBook.byHandle.get("speaker")).toBe(BOB);

  const claimedByBob = held({ by: BOB, type: SEAT_CLAIM_TYPE, key: cidText, at: 190, body: { code: claimCode(secret) } });
  const claimedBook = checkUnit(unit, [joinAda, admitAda, coordAda, invite, preCard, claimedByBob], []);
  expect(claimedBook.own.get(BOB)).toBe("Keynote Speaker");
  expect(claimedBook.handles.get(BOB)).toBe("speaker");
  expect(claimedBook.byHandle.get("speaker")).toBe(BOB);

  const release = held({ by: BOB, type: SEAT_RELEASE_TYPE, key: cidText, at: 250, body: {} });
  const releasedBook = checkUnit(unit, [joinAda, admitAda, coordAda, invite, preCard, assign, release], []);
  expect(releasedBook.own.get(BOB)).toBe("Keynote Speaker");
  expect(releasedBook.handles.get(BOB)).toBeUndefined();
  expect(releasedBook.byHandle.get("speaker")).toBeUndefined();

  const leaveBob = held({
    by: BOB,
    type: "city/role",
    key: "lb",
    at: 300,
    body: { who: BOB, kind: "resident", ok: false },
    prev: [coordAda],
  });
  const leftBook = checkUnit(unit, [joinAda, admitAda, coordAda, invite, preCard, assign, leaveBob], []);
  expect(leftBook.handles.get(BOB)).toBeUndefined();
  expect(leftBook.byHandle.get("speaker")).toBeUndefined();
});
