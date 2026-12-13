import { transcriptBytes } from "@pol/app-kit";
import { reading, readingsAsked, start, type TestDevice } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as archive from "../src/index.ts";
import type { Archive, ArchiveModel } from "../src/model.ts";
import { driveArchive } from "./cmd-driver.ts";

const CITY = "did:zu:city";
const ME = "did:zu:ada";
const COORD = "did:zu:coord";
const AUTHOR = "did:zu:author";
const A = "a".repeat(64);
const B = "b".repeat(64);
const OLD = `did:v02:${A}~n1`;

async function read(device: TestDevice): Promise<Archive> {
  device.online(true);
  await device.settle();
  await device.settle();
  return driveArchive(device.model<ArchiveModel>("archive")).sources.archive.getSnapshot();
}

function kept(device: TestDevice, type: string, key: string, author: string, inner: object, id: string): void {
  device.seed(
    CITY,
    reading({ type: type, key: `as-${id}`, to: CITY, as: key, author, body: { ...inner, v02: { id, at: 1000 } }, from: [id] }),
  );
}

test("archived material is read-only, its V0.2 comments show, and a comment on it follows it when its author signs it again", async () => {
  const device = start(archive, { me: ME, residents: [ME, COORD, AUTHOR] });
  device.office("coordinator", [COORD]);
  kept(device, "arc/item", "n1", A, { kind: "note", title: "旧笔记", text: "旧的内容" }, "i1");
  kept(device, "arc/comment", "c1", B, { item: OLD, text: "旧评论" }, "k1");
  const api = driveArchive(device.model<ArchiveModel>("archive"));
  const w = await read(device);
  const block = [...w.blocks.values()].find((b) => b.ref === OLD);
  expect(block).toMatchObject({ archived: true, by: `did:v02:${A}`, title: "旧笔记" });
  if (!block) return;
  expect(w.comments.get(block.id)?.map((c) => [c.body.text, c.archived])).toEqual([["旧评论", true]]);
  device.as(COORD, ["coordinator"]);
  const coord = (await read(device)).blocks.get(block.id);
  expect(coord?.may).toMatchObject({ hide: false, drop: false, share: false, talk: true });
  await expect(api.mark(block.id, "drop")).rejects.toThrow();
  await expect(api.edit("b", block.id, "title", "改")).rejects.toThrow();
  device.as(ME);
  await read(device);
  await api.comment(block.id, "新评论");
  expect(device.records("arc/comment").find((r) => r.header.by === ME)?.body).toEqual({ item: OLD, text: "新评论" });

  device.seed(CITY, { type: "v02/link", key: A, to: CITY, body: { id: A, did: AUTHOR } });
  device.seed(AUTHOR, {
    type: "arc/item",
    key: "n1",
    to: CITY,
    body: { kind: "note", title: "旧笔记", text: "旧的内容", v02: { id: "i1", at: 1000 } },
  });
  const now = await read(device);
  expect([...now.blocks.values()].map((b) => [b.ref, b.archived])).toEqual([[`${AUTHOR}~n1`, undefined]]);
  const id = [...now.blocks.values()][0]?.id ?? "";
  expect(now.comments.get(id)?.map((c) => c.body.text)).toEqual(["旧评论", "新评论"]);
  expect(readingsAsked(device, CITY)).toEqual(["arc/*", "ev/*", "tape/*"]);
});

test("a block's event follows a V0.2 event to where it is now: the event its host signed again", async () => {
  const HOST = "did:zu:host";
  const device = start(archive, { me: ME, residents: [ME, AUTHOR, HOST] });
  const ev = `did:v02:${B}~v02-e1`;
  const body = { title: "开幕夜", start: 1, end: 2, place: "广场", about: "", tz: "UTC" };
  device.seed(
    CITY,
    reading({
      type: "ev/event",
      key: "as-e1",
      to: CITY,
      as: "v02-e1",
      author: B,
      listed: true,
      body: { ...body, v02: { id: "e1", at: 1000 } },
      from: ["e1"],
    }),
  );
  kept(device, "arc/item", "n1", A, { kind: "note", title: "旧笔记", text: "旧的内容", event: ev }, "i1");
  let w = await read(device);
  const block = [...w.blocks.values()].find((b) => b.title === "旧笔记");
  const was = [...w.chans.values()].find((c) => c.kind === "event");
  expect(was?.ref).toBe(ev);
  expect(block?.event).toBe(was?.id);

  device.seed(CITY, { type: "v02/link", key: B, to: CITY, body: { id: B, did: HOST } });
  device.seed(HOST, { type: "ev/event", key: "v02-e1", to: CITY, body: { ...body, v02: { id: "e1", at: 1000 } } });
  w = await read(device);
  const now = [...w.chans.values()].find((c) => c.kind === "event");
  expect(now?.ref).toBe(`${HOST}~v02-e1`);
  expect(w.blocks.get(block?.id ?? "")?.event).toBe(now?.id);
  expect(now?.list.map((x) => x.block)).toEqual([block?.id]);
});

test("an archived recording plays from its take's record and the transcript file it names, archived files read, and both give way to their authors", async () => {
  const device = start(archive, { me: ME, residents: [ME, AUTHOR] });
  const ev = `did:v02:${B}~v02-e1`;
  const take = `did:v02:${A}~v02-t1`;
  const cid = "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";
  device.seed(
    CITY,
    reading({
      type: "ev/event",
      key: "as-e1",
      to: CITY,
      as: "v02-e1",
      author: B,
      listed: true,
      body: { title: "开幕夜", start: 1, end: 2, place: "广场", about: "", tz: "UTC", v02: { id: "e1", at: 1000 } },
      from: ["e1"],
    }),
  );
  const transcript = "bafkreitranscript";
  device.files.set(transcript, {
    bytes: transcriptBytes({ segs: [{ t: 1000, d: 900, sp: "1", text: "开场" }], tr: [{ t: 1000, text: "Opening" }] }),
    type: "application/json",
    state: "sent",
  });
  const takeBody = {
    event: ev,
    title: "开幕夜",
    start: 0,
    end: 360_000,
    parts: [{ n: 0, file: cid, size: 5, t0: 0, dur: 300_000, mime: "audio/webm", lv: "19" }],
    marks: [{ at: 65_000 }],
    speakers: [{ sp: "1", name: "主持人" }],
    text: { file: transcript, size: 10 },
  };
  kept(device, "tape/take", "v02-t1", A, takeBody, "t1");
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
  const w = await read(device);
  const audio = [...w.blocks.values()].find((b) => b.kind === "audio");
  expect(audio).toMatchObject({ archived: true, take, dur: 300_000, title: "录音 · 开幕夜" });
  const tp = w.tapes.get(take);
  expect(tp).toMatchObject({ id: take, archived: true, dur: 300_000, marks: [65_000], trText: [{ t: 1000, text: "Opening" }] });
  expect(tp?.parts.map((p) => [p.n, p.file])).toEqual([[0, cid]]);
  expect(tp?.segs.map((s) => [s.t, s.sp, s.text])).toEqual([[1000, "1", "开场"]]);
  expect([...(tp?.names ?? [])]).toEqual([["1", "主持人"]]);
  const files = [...w.blocks.values()].filter((b) => b.kind === "file" || b.kind === "image");
  expect(files.map((b) => [b.kind, b.archived, b.kind === "file" ? b.files?.[0]?.file : b.pic]).sort()).toEqual([
    ["file", true, cid],
    ["image", true, cid],
  ]);
  const chan = [...w.chans.values()].find((c) => c.kind === "event");
  expect(chan?.list.map((x) => x.block).sort()).toEqual([audio?.id, files.find((b) => b.kind === "file")?.id].sort());
  device.as(COORD, ["coordinator"]);
  if (audio) expect((await read(device)).blocks.get(audio.id)?.may.hide).toBe(false);

  device.as(ME);
  device.seed(CITY, { type: "v02/link", key: A, to: CITY, body: { id: A, did: AUTHOR } });
  const mine = `${AUTHOR}~v02-t1`;
  device.seed(AUTHOR, {
    type: "tape/take",
    key: "v02-t1",
    to: CITY,
    body: { ...takeBody, v02: { id: "t1", at: 1000 } },
  });
  device.seed(AUTHOR, {
    type: "arc/item",
    key: "tape-v02-t1",
    to: CITY,
    body: { kind: "note", title: "录音 · 开幕夜", text: "时长 06:00", event: ev, tags: ["录制"], v02: { id: "b1", at: 1000 } },
  });
  const now = await read(device);
  const signed = [...now.blocks.values()].find((b) => b.kind === "audio");
  expect(signed).toMatchObject({ by: AUTHOR, take: mine });
  expect(signed?.archived).toBeUndefined();
  expect(now.tapes.get(mine)?.segs.map((s) => s.text)).toEqual(["开场"]);
  expect(now.tapes.get(mine)?.parts.map((p) => p.file)).toEqual([cid]);
});

test("an upgraded author who deletes a re-signed V0.2 item hides it even offline while the city reading is still held", async () => {
  const device = start(archive, { me: AUTHOR, residents: [ME, AUTHOR] });
  kept(device, "arc/item", "v02-n1", A, { kind: "note", title: "旧笔记", text: "旧的内容" }, "i1");
  device.seed(CITY, { type: "v02/link", key: A, to: CITY, body: { id: A, did: AUTHOR } });
  device.seed(AUTHOR, {
    type: "arc/item",
    key: "v02-n1",
    to: CITY,
    body: { kind: "note", title: "旧笔记", text: "旧的内容", v02: { id: "i1", at: 1000 } },
  });
  const api = driveArchive(device.model<ArchiveModel>("archive"));
  const before = await read(device);
  const block = [...before.blocks.values()].find((b) => b.title === "旧笔记");
  expect(block).toMatchObject({ by: AUTHOR, state: "open" });
  if (!block) return;

  device.online(false);
  await api.mark(block.id, "drop");
  await device.settle();
  const after = api.sources.archive.getSnapshot();
  expect([...after.blocks.values()].filter((b) => b.may.see)).toEqual([]);
});
