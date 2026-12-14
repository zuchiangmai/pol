import { ARCHIVE_TEXT_LIMIT } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { expect, onTestFinished, test } from "vitest";
import { addPaste, groups, tally } from "../src/client/lib/intake.ts";
import * as archive from "../src/index.ts";
import type { ArchiveModel } from "../src/model.ts";

const city = "did:zu:city";
const author = "did:zu:writer";
const old = "a".repeat(64);
const id = "b".repeat(64);
const key = `v02-${id}`;
const ref = `${author}~${key}`;
const title = "转录（中文原文）· Reading Group";
const content = `开始环节\n${"原文".repeat(13_500)}🌱 Final paragraph`;
const preview = `${content.slice(0, 19_999)}…`;

function setup() {
  const device = start(archive, { city, me: author, residents: [author], roles: ["coordinator"], offline: true, hangHost: true });
  onTestFinished(() => device.dispose());
  device.seed(city, { type: "v02/link", key: old, to: city, body: { id: old, did: author } });
  const source = (text: string, options: { private?: boolean; by?: string; cut?: boolean; key?: string } = {}) =>
    device.seed(city, {
      type: "arc/item",
      key: "reading",
      to: city,
      body: {
        kind: options.cut ? "note" : "transcript",
        title,
        text,
        private: !!options.private,
        v02: { id, by: options.by ?? old, at: 1, key: options.key ?? key, ...(options.cut ? { cut: ["body"] } : {}) },
      },
    });
  const signed = (text: string, cut = true) =>
    device.seed(author, {
      type: "arc/item",
      key,
      to: city,
      body: { kind: "note", title, text, v02: { id, at: 1, ...(cut ? { cut: ["body"] } : {}) } },
    });
  const model = device.model<ArchiveModel>("archive");
  return { device, source, signed, model, commands: model.commands };
}

test("a complete verified reading fills a cut transcript without replacing its author or address", async () => {
  const { device, source, signed, commands } = setup();
  source(preview, { cut: true });
  signed(preview);
  const before = await commands.index.run({ kind: "transcript" });
  if (!before.ok || !before.data.items[0]) throw new Error("Missing transcript");
  const item = before.data.items[0];
  expect(item).toMatchObject({ ref, by: author, kind: "transcript", incomplete: true });
  expect(await commands.readRange.run({ ref, limit: 1 })).toMatchObject({ ok: true, data: { incomplete: true } });
  source(content);
  await device.settle();
  const after = await commands.index.run({ kind: "text" });
  if (!after.ok || !after.data.items[0]) throw new Error("Missing text");
  expect(after.data.items).toHaveLength(1);
  const current = after.data.items[0];
  expect(current).toMatchObject({ ref, by: author, id: item.id, kind: "transcript" });
  expect(current.incomplete).toBeUndefined();
  expect(current.version).not.toBe(item.version);
  expect(await commands.readRange.run({ ref, version: item.version })).toMatchObject({ ok: false, error: { code: "conflict" } });
  const shown = await commands.show.run({ id: item.id });
  expect(shown.ok && shown.data.block?.body === content).toBe(true);
  const tail = await commands.readRange.run({ ref, version: current.version, offset: Array.from(content).length - 15 });
  expect(tail).toMatchObject({ ok: true, data: { content: "Final paragraph", hasMore: false } });
  const part = await commands.readRange.run({ ref, part: "transcript", offset: Array.from(content).length - 15 });
  expect(part).toMatchObject({ ok: true, data: { part: "transcript", content: "Final paragraph", hasMore: false } });
  expect((await commands.readRange.run({ ref, part: "transcript", fromMs: 1 })).ok).toBe(false);
  const searched = await commands.search.run({ query: "Final paragraph" });
  expect(searched.ok && searched.data.items[0]?.kind).toBe("transcript");
  device.seed(author, { type: "arc/edit", key: ref, to: city, body: { body: "New edition" } });
  await device.settle();
  expect(await commands.readRange.run({ ref })).toMatchObject({ ok: true, data: { content: "New edition" } });
});

test.each([
  { issue: "changed prefix", original: `x${content}`, text: preview, options: {}, cut: true },
  { issue: "private source", original: content, text: preview, options: { private: true }, cut: true },
  { issue: "different key", original: content, text: preview, options: { key: "other" }, cut: true },
  { issue: "different author", original: content, text: preview, options: { by: "f".repeat(64) }, cut: true },
  { issue: "ordinary ellipsis", original: content, text: preview, options: {}, cut: false },
  { issue: "edited by the author", original: content, text: "Author's update", options: {}, cut: true },
])("does not splice content from a $issue", async ({ original, text, options, cut }) => {
  const { signed, source, commands } = setup();
  source(original, options);
  signed(text, cut);
  const shown = await commands.show.run({ id: ref });
  expect(shown.ok && shown.data.block?.body === text).toBe(true);
  if (text !== preview || !cut) expect(shown.ok && shown.data.block?.incomplete).toBeUndefined();
});

test("a title alone cannot turn an ordinary personal text into a transcript", async () => {
  const { device, commands } = setup();
  device.seed(author, { type: "arc/item", key: "a", to: city, body: { kind: "note", title, text: "Not a transcript" } });
  device.seed(author, {
    type: "arc/item",
    key: "q",
    to: city,
    body: { kind: "note", title: "报名提问 · A", text: "Why?", v02: { id, at: 1 } },
  });
  const items = await commands.index.run({});
  expect(items.ok && items.data.items.map((x) => x.kind).sort()).toEqual(["questions", "text"]);
  const questions = await commands.index.run({ kind: "questions" });
  expect(questions.ok && questions.data.items.map((x) => x.ref)).toEqual([`${author}~q`]);
});

test.each(["text", "transcript", "questions"] as const)("adds and edits a long %s without silent clipping", async (kind) => {
  const { commands, device } = setup();
  const channel = await commands.newChannel.run({ title: "Research" });
  if (!channel.ok) throw new Error(channel.error.code);
  const target = channel.data.code;
  const body = `\n   ${content}\n\n  https://example.org/page?x=1\n  ${"🪴".repeat(24_000)}\n\n`;
  const parsed = await commands.parseIntake.run({ kind, text: body });
  if (!parsed.ok) throw new Error(parsed.error.code);
  expect(parsed.data.items).toHaveLength(1);
  expect(parsed.data.items[0]?.kind).toBe(kind);
  expect(parsed.data.items[0]?.body === body).toBe(true);
  const tray = addPaste([], body, () => "demo", kind);
  expect(tray[0]?.body === body).toBe(true);
  expect(groups(tray).map((group) => group.key)).toEqual([kind]);
  expect(tally(tray).text).toBe(1);
  expect(addPaste(tray, body, () => "again", kind)).toHaveLength(1);
  const added = await commands.addItem.run({ channel: target, kind, title: "A readable item", body });
  if (!added.ok) throw new Error(added.error.code);
  const id = added.data.code;
  await device.settle();
  const shown = await commands.show.run({ id });
  expect(shown.ok && shown.data.block?.kind).toEqual(kind);
  expect(shown.ok && shown.data.block?.body === body).toBe(true);
  const updated = `${body}\nEnd`;
  const edit = (value: string) => commands.edit.run({ kind: "b", id, key: "body", value });
  expect((await edit(updated)).ok).toBe(true);
  const oversize = "x".repeat(ARCHIVE_TEXT_LIMIT + 1);
  expect((await edit(oversize)).ok).toBe(false);
  expect((await commands.addItem.run({ channel: target, kind, title: "Too large", body: oversize })).ok).toBe(false);
  await device.settle();
  const after = await commands.show.run({ id });
  expect(after.ok && after.data.block?.body === updated).toBe(true);
  const list = await commands.index.run({ channel: target, kind });
  expect(list.ok && list.data.items.map((row) => row.kind)).toEqual([kind]);
});

test("recovers full text when the city holds both an older cut reading and a newer complete reading under different keys", async () => {
  const { device, signed, commands } = setup();
  device.seed(city, {
    type: "arc/item",
    key: "reading-legacy-cut",
    to: city,
    at: 100,
    body: { kind: "note", title, text: preview, v02: { id, by: old, at: 1, key, cut: ["body"] } },
  });
  device.seed(city, {
    type: "arc/item",
    key: "reading-upgraded-full",
    to: city,
    at: 200,
    body: { kind: "transcript", title, text: content, v02: { id, by: old, at: 1, key } },
  });
  signed(preview);
  await device.settle();
  const shown = await commands.show.run({ id: ref });
  expect(shown.ok && shown.data.block?.body).toBe(content);
  expect(shown.ok && shown.data.block?.incomplete).toBeUndefined();
});
