// What the city keeps from V0.2 (kinds/v02.ts) in 档案馆: archived material
// and comments show with the real, nobody hides or edits them, and a comment
// on archived material stays with it when its author signs it again.

import { start, type TestDevice } from "@pol/app-kit/testing";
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
    type: "v02/as",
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
  device.seed(AUTHOR, { type: "v02/from", key: A, to: CITY, body: { id: A, statement: new Uint8Array(1) } });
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
});
