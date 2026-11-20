// What the city keeps from V0.2 (kinds/v02.ts) in 档案馆: archived material
// and comments show with the real, nobody hides or edits them, and a comment
// on archived material stays with it when its author signs it again.

import { start, type TestDevice, typesAsked } from "@pol/app-kit/testing";
import type { ArchiveApi } from "@pol/app-kit/views/archive";
import { expect, test } from "vitest";
import * as archive from "../src/index.ts";

const CITY = "did:zu:city";
const ME = "did:zu:ada";
const COORD = "did:zu:coord";
const AUTHOR = "did:zu:author";
const A = "a".repeat(64);
const B = "b".repeat(64);
const OLD = `did:v02:${A}~n1`;

const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

function kept(device: TestDevice, type: string, key: string, author: string, inner: object, id: string): void {
  device.seed(CITY, {
    type: `v02-${type}`,
    key: `as-${id}`,
    to: CITY,
    body: { type, key, author, at: 1000, body: { ...inner, v02: { id, at: 1000 } }, from: [id] },
  });
}

test("archived material is read-only, its V0.2 comments show, and a comment on it follows it when its author signs it again", async () => {
  const device = start(archive, { me: ME, residents: [ME, COORD, AUTHOR] });
  device.office("coordinator", [COORD]);
  kept(device, "arc/item", "n1", A, { kind: "note", title: "旧笔记", text: "旧的内容" }, "i1");
  kept(device, "arc/comment", "c1", B, { item: OLD, text: "旧评论" }, "k1");
  const api = device.allShown().find((s) => s.view === "archive")?.api as ArchiveApi & { ready: Promise<void> };
  await api.ready;
  await settle();
  const w = api.world();
  const block = [...w.blocks.values()].find((b) => b.ref === OLD);
  expect(block).toMatchObject({ archived: true, by: `did:v02:${A}`, title: "旧笔记" });
  if (!block) return;
  expect(w.comments.get(block.id)?.map((c) => [c.body.text, c.archived])).toEqual([["旧评论", true]]);
  // Nobody hides, deletes, edits it or changes its sharer; a resident may still talk about it.
  device.as(COORD, ["coordinator"]);
  expect(api.canMark(w, block, "hide")).toBe(false);
  expect(api.canShare(w, block)).toBe(false);
  await expect(api.mark(block.id, "drop")).rejects.toThrow();
  await expect(api.edit("b", block.id, "title", "改")).rejects.toThrow();
  device.as(ME);
  await api.comment(block.id, "新评论");
  expect(device.records("arc/comment")[0]?.body).toEqual({ item: OLD, text: "新评论" });

  // Its author upgrades and signs it again: the archived one gives way, both comments stay with the new record.
  device.seed(CITY, { type: "v02/link", key: A, to: CITY, body: { id: A, did: AUTHOR } });
  device.seed(AUTHOR, {
    type: "arc/item",
    key: "n1",
    to: CITY,
    body: { kind: "note", title: "旧笔记", text: "旧的内容", v02: { id: "i1", at: 1000 } },
  });
  api.load();
  await settle();
  const now = api.world();
  expect([...now.blocks.values()].map((b) => [b.ref, b.archived])).toEqual([[`${AUTHOR}~n1`, undefined]]);
  const id = [...now.blocks.values()][0]?.id ?? "";
  expect(now.comments.get(id)?.map((c) => c.body.text)).toEqual(["旧评论", "新评论"]);
  // Of what the city keeps from V0.2, 档案馆 asks for the archive, the recordings and the events, a class each: no card, no notice.
  expect(typesAsked(device, "v02-")).toEqual(["v02-arc/*", "v02-ev/*", "v02-tape/*"]);
});

test("an archived recording plays from its take's files and transcript, archived files read, and both give way to their authors", async () => {
  const device = start(archive, { me: ME, residents: [ME, AUTHOR] });
  const ev = `did:v02:${B}~v02-e1`;
  const take = `did:v02:${A}~v02-t1`;
  const cid = "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";
  device.seed(CITY, {
    type: "v02-ev/event",
    key: "as-e1",
    to: CITY,
    body: {
      type: "ev/event",
      key: "v02-e1",
      author: B,
      at: 1000,
      listed: true,
      body: { title: "开幕夜", start: 1, end: 2, place: "广场", about: "", tz: "UTC", v02: { id: "e1", at: 1000 } },
      from: ["e1"],
    },
  });
  kept(device, "tape/take", "v02-t1", A, { event: ev, title: "开幕夜", start: 0, end: 360_000 }, "t1");
  kept(device, "tape/part", "v02-t1-p0", A, { take, n: 0, file: cid, size: 5, t0: 0, dur: 300_000, mime: "audio/webm", lv: "19" }, "p0");
  kept(device, "tape/text", "v02-x1", A, { take, segs: [{ t: 1000, d: 900, sp: "1", text: "开场" }], tr: "Opening" }, "x1");
  kept(device, "tape/mark", "v02-m1", A, { take, at: 65_000 }, "m1");
  kept(device, "arc/item", "tape-v02-t1", A, { kind: "note", title: "录音 · 开幕夜", text: "时长 06:00", event: ev, tags: ["录制"] }, "b1");
  const blob = { $type: "blob", ref: { toString: () => cid }, mime: "application/pdf", size: 5 };
  kept(
    device,
    "arc/file",
    "v02-f1",
    A,
    { kind: "file", title: "讲稿", file: { cid, type: "application/pdf", size: 5, blob }, pages: 3, event: ev },
    "f1",
  );
  kept(device, "arc/file", "v02-f2", A, { kind: "image", title: "图片", file: { cid, type: "image/png", size: 5 }, w: 4, h: 3 }, "f2");
  const api = device.allShown().find((s) => s.view === "archive")?.api as ArchiveApi & { ready: Promise<void> };
  await api.ready;
  await settle();
  const w = api.world();
  const audio = [...w.blocks.values()].find((b) => b.kind === "audio");
  expect(audio).toMatchObject({ archived: true, take, dur: 300_000, title: "录音 · 开幕夜" });
  const tp = api.tapeOf(take, w);
  expect(tp).toMatchObject({ id: take, archived: true, dur: 300_000, marks: [65_000], trText: [{ t: 1000, text: "Opening" }] });
  expect(tp?.parts.map((p) => [p.n, p.file])).toEqual([[0, cid]]);
  expect(tp?.segs.map((s) => [s.t, s.sp, s.text])).toEqual([[1000, "1", "开场"]]);
  const files = [...w.blocks.values()].filter((b) => b.kind === "file" || b.kind === "image");
  expect(files.map((b) => [b.kind, b.archived, b.kind === "file" ? b.files?.[0]?.file : b.pic]).sort()).toEqual([
    ["file", true, cid],
    ["image", true, cid],
  ]);
  // In the event it was put into; nobody hides or deletes it.
  const chan = [...w.chans.values()].find((c) => c.kind === "event");
  expect(chan?.list.map((x) => x.block).sort()).toEqual([audio?.id, files.find((b) => b.kind === "file")?.id].sort());
  device.as(COORD, ["coordinator"]);
  if (audio) expect(api.canMark(w, audio, "hide")).toBe(false);

  // The recorder signs the take, its file, transcript and note again: they are theirs, and it still plays.
  device.as(ME);
  device.seed(CITY, { type: "v02/link", key: A, to: CITY, body: { id: A, did: AUTHOR } });
  const mine = `${AUTHOR}~v02-t1`;
  device.seed(AUTHOR, {
    type: "tape/take",
    key: "v02-t1",
    to: CITY,
    body: { event: ev, title: "开幕夜", start: 0, end: 360_000, v02: { id: "t1", at: 1000 } },
  });
  device.seed(AUTHOR, {
    type: "tape/part",
    key: "v02-t1-p0",
    to: CITY,
    body: { take: mine, n: 0, file: cid, size: 5, t0: 0, dur: 300_000, mime: "audio/webm", lv: "19", v02: { id: "p0", at: 1000 } },
  });
  device.seed(AUTHOR, {
    type: "arc/item",
    key: "tape-v02-t1",
    to: CITY,
    body: { kind: "note", title: "录音 · 开幕夜", text: "时长 06:00", event: ev, tags: ["录制"], v02: { id: "b1", at: 1000 } },
  });
  api.load();
  await settle();
  const now = api.world();
  const signed = [...now.blocks.values()].find((b) => b.kind === "audio");
  expect(signed).toMatchObject({ by: AUTHOR, take: mine });
  expect(signed?.archived).toBeUndefined();
  // The transcript they have not signed yet still shows, by the take it now belongs to.
  expect(api.tapeOf(mine, now)?.segs.map((s) => s.text)).toEqual(["开场"]);
});
