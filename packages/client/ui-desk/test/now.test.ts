import type { Happening } from "@pol/app-kit/kinds";
import { expect, test } from "vitest";
import { blocksOf, type NowBlock, type NowFeed, noticesOf, nowOf, progressOf, seatsOf } from "../src/client/now-rules.ts";

const H = 3_600_000;
const NOW = Date.UTC(2026, 11, 4, 12, 0);
const ME = "did:zu:me";

function event(
  key: string,
  start: number,
  end: number,
  more: Omit<Partial<Happening>, "body"> & { readonly body?: Partial<Happening["body"]> } = {},
): Happening {
  const { body, ...rest } = more;
  return {
    ref: `did:zu:host~${key}`,
    host: "did:zu:host",
    key,
    at: 0,
    body: { title: key, start, end, place: "中庭", about: "", ...body },
    standing: "on",
    why: undefined,
    joined: [],
    seen: [],
    hosts: ["did:zu:host"],
    ...rest,
  };
}

const feed = (happenings: readonly Happening[], blocks: NowFeed["blocks"] = []): NowFeed => ({
  ready: true,
  at: NOW,
  happenings,
  blocks,
  notices: [],
});
const block = (id: string, at: number): NowBlock => ({ id, title: id, by: "", at, kind: "text", picture: undefined });

test("the happening is the person's own event under way before a public one, and a whole-day event is never the happening", () => {
  const view = nowOf(
    feed([
      event("public", NOW - H, NOW + H / 2),
      event("mine", NOW - H, NOW + 2 * H, { joined: [ME, "did:zu:b"], seen: [ME] }),
      event("day", NOW - 3 * H, NOW + 9 * H, { body: { allDay: true } }),
      event("season", NOW - 10 * 24 * H, NOW + 10 * 24 * H),
    ]),
    ME,
    false,
  );
  expect(view.happening).toMatchObject({ title: "mine", relation: "going", going: 2, seen: 1 });
  expect(view.next).toEqual([]);
});

test("a hosted event with sign-ups waiting is an approval and nothing else; the waiting are those the shared calendar marks pending", () => {
  const view = nowOf(
    feed([
      event("workshop", NOW + 26 * H, NOW + 28 * H, {
        hosts: ["did:zu:host", ME],
        joined: ["a", "b", "c", "d"],
        approved: ["a"],
        pending: ["b", "c", "d"],
        body: { cap: 16, approve: true },
      }),
      event("over", NOW - 5 * H, NOW - 4 * H, { hosts: [ME], joined: ["x"], approved: [], pending: ["x"] }),
    ]),
    ME,
    false,
  );
  expect(view.approvals).toEqual([
    { ref: "did:zu:host~workshop", title: "workshop", start: NOW + 26 * H, waiting: 3, people: ["b", "c", "d"], going: 1, cap: 16 },
  ]);
  expect(view.next).toEqual([]);
});

test("a hosted event under way is the happening even while sign-ups wait, and is no approval as well", () => {
  const view = nowOf(
    feed([event("talk", NOW - H, NOW + H, { hosts: [ME], joined: ["a", "b"], approved: ["a"], pending: ["b"], body: { approve: true } })]),
    ME,
    false,
  );
  expect(view.happening?.title).toBe("talk");
  expect(view.approvals).toEqual([]);
});

test("next lists the week ahead, the person's own first, and leaves out unlisted, declined and cancelled events of others", () => {
  const view = nowOf(
    feed([
      event("public-soon", NOW + H, NOW + 2 * H),
      event("mine-later", NOW + 30 * H, NOW + 31 * H, { approved: [ME], joined: [ME] }),
      event("waiting", NOW + 40 * H, NOW + 41 * H, { joined: [ME], pending: [ME], approved: [] }),
      event("link-only", NOW + 3 * H, NOW + 4 * H, { body: { scope: "link" } }),
      event("declined", NOW + 3 * H, NOW + 4 * H, { standing: "declined" }),
      event("cancelled", NOW + 3 * H, NOW + 4 * H, { standing: "cancelled" }),
      event("far", NOW + 8 * 24 * H, NOW + 8 * 24 * H + H),
    ]),
    ME,
    false,
  );
  expect(view.next.map((e) => [e.title, e.relation])).toEqual([
    ["mine-later", "going"],
    ["waiting", "pending"],
    ["public-soon", "public"],
  ]);
});

test("events waiting for a review are counted for a curator or coordinator only", () => {
  const happenings = [
    event("a", NOW + H, NOW + 2 * H, { standing: "pending" }),
    event("b", NOW - 3 * H, NOW - 2 * H, { standing: "pending" }),
  ];
  expect(nowOf(feed(happenings), ME, true).reviews).toBe(1);
  expect(nowOf(feed(happenings), ME, false).reviews).toBe(0);
});

test("someone with no identity sees every listed event as public", () => {
  const view = nowOf(feed([event("e", NOW - H, NOW + H, { joined: [ME] })]), undefined, false);
  expect(view.happening?.relation).toBe("public");
});

test("fresh holds the archive's items of the last week, newest first", () => {
  const view = nowOf(feed([], [block("old", NOW - 8 * 24 * H), block("a", NOW - 2 * H), block("b", NOW - H)]), ME, false);
  expect(view.fresh.map((b) => b.id)).toEqual(["b", "a"]);
});

test("blocksOf keeps open, public, taken-in items with a title, and reads nothing from what is not the archive", () => {
  const blocks = new Map<string, object>([
    ["1", { id: "1", title: "文字稿", by: "did:zu:ada", at: 5, kind: "text", state: "open", private: false }],
    [
      "6",
      { id: "6", title: "合影", by: "did:zu:bo", at: 4, kind: "image", state: "open", private: false, pic: "bafy", picType: "image/jpeg" },
    ],
    ["7", { id: "7", title: "讲稿", at: 3, kind: "doc", state: "open", private: false, pic: "bafz", picType: "application/pdf" }],
    ["2", { id: "2", title: "私人", at: 6, kind: "text", state: "open", private: true }],
    ["3", { id: "3", title: "藏起", at: 7, kind: "text", state: "hide", private: false }],
    ["4", { id: "4", title: "待收", at: 8, kind: "text", state: "open", private: false, waiting: true }],
    ["5", { id: "5", title: " ", at: 9, kind: "text", state: "open", private: false }],
  ]);
  expect(blocksOf({ blocks })).toEqual([
    { id: "1", title: "文字稿", by: "did:zu:ada", at: 5, kind: "text", picture: undefined },
    { id: "6", title: "合影", by: "did:zu:bo", at: 4, kind: "image", picture: { cid: "bafy", type: "image/jpeg" } },
    { id: "7", title: "讲稿", by: "", at: 3, kind: "doc", picture: undefined },
  ]);
  expect(blocksOf(undefined)).toEqual([]);
  expect(blocksOf({ blocks: [] })).toEqual([]);
});

test("progress runs from 0 at the start to 1 at the end", () => {
  expect(progressOf({ start: 0, end: 100 }, 25)).toBe(0.25);
  expect(progressOf({ start: 0, end: 100 }, -5)).toBe(0);
  expect(progressOf({ start: 0, end: 100 }, 500)).toBe(1);
});

test("an event's cover is its kept file, else the picture of an event taken in from elsewhere", () => {
  const file = { $type: "blob" as const, ref: { toString: () => "bafycover" }, mime: "image/webp", size: 10 };
  const view = nowOf(
    feed([
      event("kept", NOW + H, NOW + 2 * H, { body: { coverFile: file } }),
      event("taken", NOW + 3 * H, NOW + 4 * H, { body: { src: { from: "luma", id: "x" }, image: "https://img.example/x.png" } }),
      event("bare", NOW + 5 * H, NOW + 6 * H, { body: { cover: "v02-id" } }),
    ]),
    ME,
    false,
  );
  expect(view.next.map((e) => e.cover)).toEqual([
    { cid: "bafycover", type: "image/webp" },
    { url: "https://img.example/x.png" },
    undefined,
  ]);
});

test("the waiting take no seat: the open seats are what the approved leave, and the waiting past them are counted over", () => {
  expect(seatsOf(10, 4, 16)).toEqual({ going: 10, waiting: 4, free: 6, over: 0 });
  expect(seatsOf(14, 5, 16)).toEqual({ going: 14, waiting: 2, free: 2, over: 3 });
  expect(seatsOf(18, 1, 16)).toEqual({ going: 18, waiting: 0, free: 0, over: 1 });
});

test("the notices 此刻 turns through are the board's newest three with words, and none come from what is not a board", () => {
  const note = (id: string, at: number, text: string) => ({ id, by: "did:zu:c", at, body: { text }, pending: false });
  const board = {
    notices: [note("blank", 9, "  "), note("n4", 8, "厨房本周值日表"), note("n3", 7, "三"), note("n2", 6, "二"), note("n1", 5, "一")],
  };
  expect(noticesOf(board)).toEqual([
    { id: "n4", text: "厨房本周值日表", at: 8 },
    { id: "n3", text: "三", at: 7 },
    { id: "n2", text: "二", at: 6 },
  ]);
  expect(noticesOf({ notices: [] })).toEqual([]);
  expect(noticesOf(undefined)).toEqual([]);
  expect(noticesOf({ notices: "x" })).toEqual([]);
});
