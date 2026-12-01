import { expect, test } from "vitest";
import { bytesOf, eventOf, findIn, sizeText, sortCells } from "../src/client/lib/items.ts";
import { kindOf, type WallCell } from "../src/client/lib/wall.ts";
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
  inCity: false,
  ...more,
});

const chan = (id: string, kind: Chan["kind"]): Chan => ({
  id,
  ref: `did:zu:a~${id}`,
  kind,
  by: "did:zu:a",
  at: 0,
  updated: 0,
  title: id,
  about: "",
  status: kind === "event" ? "event" : "open",
  city: "",
  list: [],
  in: [],
  pending: false,
  may: { add: false, file: false },
});

const cell = (b: Block): WallCell => ({ b, role: "plain", kind: kindOf(b), wide: false });
const name = (b: Block): string => b.title;

test("cells sort newest first, oldest first, or by name", () => {
  const cells = [cell(block("b", "text", { at: 2 })), cell(block("a", "text", { at: 3 })), cell(block("c", "text", { at: 1 }))];
  expect(sortCells(cells, "new", name).map((x) => x.b.id)).toEqual(["a", "b", "c"]);
  expect(sortCells(cells, "old", name).map((x) => x.b.id)).toEqual(["c", "b", "a"]);
  expect(sortCells(cells, "name", name).map((x) => x.b.id)).toEqual(["a", "b", "c"]);
});

test("a filter finds a cell by its name, its words or its site, in any case", () => {
  const cells = [
    cell(block("Poster", "image")),
    cell(block("note", "text", { body: "Bring the projector" })),
    cell(block("x", "link", { site: "github.com" })),
  ];
  expect(findIn(cells, "", name)).toHaveLength(3);
  expect(findIn(cells, "poster", name).map((x) => x.b.id)).toEqual(["Poster"]);
  expect(findIn(cells, "PROJECTOR", name).map((x) => x.b.id)).toEqual(["note"]);
  expect(findIn(cells, "github", name).map((x) => x.b.id)).toEqual(["x"]);
});

test("a block comes from the event it names, else the first event it was placed into", () => {
  const ev1 = chan("ev1", "event");
  const ev2 = chan("ev2", "event");
  const topic = chan("topic", "channel");
  const chans = new Map([ev1, ev2, topic].map((c) => [c.id, c] as const));
  const at = { by: "did:zu:a", at: 0, own: true };
  expect(eventOf({ chans }, block("a", "text", { event: "ev2", in: [{ chan: "ev1", ...at }] }))?.id).toBe("ev2");
  expect(
    eventOf(
      { chans },
      block("b", "text", {
        in: [
          { chan: "topic", ...at },
          { chan: "ev1", ...at },
        ],
      }),
    )?.id,
  ).toBe("ev1");
  expect(eventOf({ chans }, block("c", "text", { in: [{ chan: "topic", ...at }] }))).toBeUndefined();
});

test("a block's size is all its files together; none is nothing", () => {
  const f = (size: number) => ({ file: "x", size, type: "application/pdf", name: "x.pdf" });
  expect(bytesOf(block("a", "file", { files: [f(1000), f(2000)] }))).toBe(3000);
  expect(bytesOf(block("b", "link"))).toBe(0);
  expect(sizeText(287_744)).toBe("281 KB");
  expect(sizeText(3_355_443)).toBe("3.2 MB");
});
