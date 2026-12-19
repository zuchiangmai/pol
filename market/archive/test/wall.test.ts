import { expect, test } from "vitest";
import { countsOf, kindOf, roleOf, shownOf, viewOf, wallOf } from "../src/client/lib/wall.ts";
import type { ArcKind, Block, BlockMay, Chan } from "../src/model.ts";

const SEE: BlockMay = { see: true, talk: true, share: false, open: false, hide: false, drop: false, mine: false };

const block = (id: string, kind: ArcKind, more: Partial<Block> = {}): Block => ({
  id,
  ref: `did:zu:a~${id}`,
  by: "did:zu:a",
  at: 0,
  kind,
  title: id,
  body: "",
  url: "",
  pic: "",
  picType: "",
  desc: "",
  site: "",
  w: 0,
  h: 0,
  ups: 0,
  done: false,
  take: "",
  dur: 0,
  from: [],
  in: [],
  state: "open",
  private: false,
  sharer: { by: "did:zu:a" },
  pending: false,
  may: SEE,
  inCity: true,
  ...more,
});

const chan = (title: string, blocks: readonly Block[]): Chan => ({
  id: "c",
  ref: "did:zu:a~c",
  kind: "event",
  by: "did:zu:a",
  at: 0,
  updated: 0,
  title,
  about: "",
  status: "event",
  city: "",
  list: blocks.map((b) => ({ chan: "c", block: b.id, by: b.by, at: b.at, own: true })),
  in: [],
  pending: false,
  may: { add: true, file: true },
});

const shelf = (c: Chan, blocks: readonly Block[]) => ({
  chans: new Map([[c.id, c]]),
  blocks: new Map(blocks.map((b) => [b.id, b])),
});

const TITLE = "开幕夜";
const BLOCKS: readonly Block[] = [
  block("photo1", "image"),
  block("talk", "audio", { title: "录音 · 第二段" }),
  block("note", "text", { body: "一段话" }),
  block("minutes1", "text", { from: ["note"] }),
  block("whole", "audio", { title: `录音 · ${TITLE}` }),
  block("link1", "link", { url: "https://example.org/a" }),
  block("deck", "file"),
  block("photo2", "image"),
  block("minutes2", "text", { from: ["photo1"] }),
  block("talk2", "audio", { title: "Recording · Q&A" }),
];
const C = chan(TITLE, BLOCKS);
const W = shelf(C, BLOCKS);

test("each block's role: the whole event's recording, another recording, recap, or plain; only plain ones are one cell wide", () => {
  expect(BLOCKS.map((b) => [b.id, roleOf(b, C)])).toEqual([
    ["photo1", "plain"],
    ["talk", "rec"],
    ["note", "plain"],
    ["minutes1", "recap"],
    ["whole", "whole"],
    ["link1", "plain"],
    ["deck", "plain"],
    ["photo2", "plain"],
    ["minutes2", "recap"],
    ["talk2", "rec"],
  ]);
  for (const x of wallOf(W, C)) expect(x.wide).toBe(x.role !== "plain" && x.role !== "replay");
  expect(roleOf(block("x", "audio", { title: "录音 · 别的一场" }), C)).toBe("rec");
  expect(roleOf(block("poster", "image", { from: ["photo1"] }), C)).toBe("plain");
  expect(roleOf(block("recap1", "recap"), C)).toBe("recap");
  expect(roleOf(block("replay1", "deck"), C)).toBe("replay");
  expect(roleOf(block("art1", "article"), C)).toBe("plain");
});

test("replays sort ahead of partial recordings and camera photos while keeping standard single-column card width", () => {
  const photo = block("dsc001", "image");
  const clip = block("clip", "audio", { title: "Recording · Q&A" });
  const replay = block("replay1", "deck");
  const recap = block("recap1", "recap");
  const whole = block("whole", "audio", { title: `录音 · ${TITLE}` });
  const c = chan(TITLE, [photo, clip, replay, recap, whole]);
  const cells = wallOf(shelf(c, [photo, clip, replay, recap, whole]), c);
  expect(cells.map((x) => [x.b.id, x.role, x.wide])).toEqual([
    ["whole", "whole", true],
    ["recap1", "recap", true],
    ["replay1", "replay", false],
    ["clip", "rec", true],
    ["dsc001", "plain", false],
  ]);
});

test("the wall stands the whole event's recording first, then minutes, then other recordings, then the rest, each in the order it was put in", () => {
  expect(wallOf(W, C).map((x) => x.b.id)).toEqual([
    "whole",
    "minutes1",
    "minutes2",
    "talk",
    "talk2",
    "photo1",
    "note",
    "link1",
    "deck",
    "photo2",
  ]);
});

test("within one rank the cells keep the order itemsOf gave, whichever way round they are put in", () => {
  const reversed = [...BLOCKS].reverse();
  const c = chan(TITLE, reversed);
  const plain = wallOf(shelf(c, reversed), c)
    .filter((x) => x.role === "plain")
    .map((x) => x.b.id);
  expect(plain).toEqual(["photo2", "deck", "link1", "note", "photo1"]);
});

test("a block the person may not see stands nowhere on the wall", () => {
  const gone = [...BLOCKS, block("secret", "image", { may: { ...SEE, see: false } })];
  const c = chan(TITLE, gone);
  expect(wallOf(shelf(c, gone), c).some((x) => x.b.id === "secret")).toBe(false);
});

test("查看 counts each kind there is, in its order (Recaps, Audio, Photos, Files, Links, Text), and shows only the chosen kind", () => {
  const cells = wallOf(W, C);
  expect(countsOf(cells)).toEqual([
    { kind: "recap", n: 2 },
    { kind: "audio", n: 3 },
    { kind: "image", n: 2 },
    { kind: "file", n: 1 },
    { kind: "link", n: 1 },
    { kind: "text", n: 1 },
  ]);
  expect(kindOf(BLOCKS[3] as Block)).toBe("recap");
  expect(kindOf(block("r1", "recap"))).toBe("recap");
  expect(kindOf(block("a1", "article"))).toBe("article");
  expect(kindOf(BLOCKS[2] as Block)).toBe("text");
  expect(shownOf(cells, "all")).toBe(cells);
  expect(shownOf(cells, "audio").map((x) => x.b.id)).toEqual(["whole", "talk", "talk2"]);
  expect(shownOf(cells, "text").map((x) => x.b.id)).toEqual(["note"]);
  expect(shownOf(cells, "recap").map((x) => x.b.id)).toEqual(["minutes1", "minutes2"]);
});

test("a kind with nothing left on the wall is not offered, and a view of it falls back to everything", () => {
  const some = BLOCKS.filter((b) => b.kind === "image");
  const c = chan(TITLE, some);
  const counts = countsOf(wallOf(shelf(c, some), c));
  expect(counts).toEqual([{ kind: "image", n: 2 }]);
  expect(viewOf("image", counts)).toBe("image");
  expect(viewOf("audio", counts)).toBe("all");
  expect(viewOf("all", counts)).toBe("all");
  expect(countsOf([])).toEqual([]);
});

test("a sealed live report stands wide right after the whole event's recording without polluting Recaps filter counts", () => {
  const rep = block("rep1", "report", { report: "did:zu:a~rep1", title: "现场讨论" });
  const whole = block("whole", "audio", { title: "录音 · Opening" });
  const note = block("note", "text", { body: "quick note" });
  const c = chan("Opening", [note, rep, whole]);
  const cells = wallOf(shelf(c, [note, rep, whole]), c);
  expect(kindOf(rep)).toBe("text");
  expect(roleOf(rep, c)).toBe("recap");
  expect(cells.map((x) => [x.b.id, x.wide])).toEqual([
    ["whole", true],
    ["rep1", true],
    ["note", false],
  ]);
  expect(countsOf(cells)).toEqual([
    { kind: "audio", n: 1 },
    { kind: "text", n: 2 },
  ]);
});
