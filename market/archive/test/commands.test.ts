import { checkCommandSchemas, checkCommandsOffline, start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as archive from "../src/index.ts";
import type { ArchiveModel } from "../src/model.ts";

const CITY = "did:zu:city";
const ME = "did:zu:ada";

test("archive command schemas and offline read checks pass with hung host", async () => {
  const device = start(archive, { me: ME, city: CITY, roles: ["coordinator"], offline: true, hangHost: true });
  const model = device.model<ArchiveModel>("archive");
  expect(checkCommandSchemas("archive", model.commands)).toEqual([]);
  expect(await checkCommandsOffline("archive", model.commands)).toEqual([]);
  device.dispose();
});

test("cold-start headless reads and writes work immediately on a seeded offline device without UI subscribers", async () => {
  const device = start(archive, { me: ME, city: CITY, residents: [ME], roles: ["coordinator"], offline: true, hangHost: true });
  device.seed(ME, {
    type: "arc/channel",
    key: "ch1",
    to: CITY,
    body: { title: "History", about: "City notes", status: "open" },
  });
  device.seed(ME, {
    type: "arc/item",
    key: "it1",
    to: CITY,
    body: { kind: "note", title: "Opening Note", text: "Welcome to Zuzalu archive." },
  });
  device.seed(ME, {
    type: "arc/connect",
    key: "cn1",
    to: CITY,
    body: { chan: `${ME}~ch1`, to: `${ME}~it1` },
  });

  const model = device.model<ArchiveModel>("archive");

  const chans = await model.commands.channels.run({});
  expect(chans.ok).toBe(true);
  if (!chans.ok) return;
  expect(chans.data.channels).toHaveLength(1);
  const historyChan = chans.data.channels[0];
  expect(historyChan?.title).toBe("History");

  const listed = await model.commands.list.run({ channel: historyChan?.code ?? "" });
  expect(listed.ok).toBe(true);
  if (!listed.ok) return;
  expect(listed.data.blocks).toHaveLength(1);
  const note = listed.data.blocks[0];
  expect(note?.title).toBe("Opening Note");

  const searched = await model.commands.search.run({ query: "Zuzalu" });
  expect(searched.ok).toBe(true);
  if (searched.ok) {
    expect(searched.data.items).toHaveLength(1);
    expect(searched.data.items[0]?.id).toBe(note?.id);
  }

  const shown = await model.commands.show.run({ id: note?.code ?? "" });
  expect(shown.ok).toBe(true);
  if (shown.ok) {
    expect(shown.data.entity).toBe("block");
    expect(shown.data.block?.title).toBe("Opening Note");
  }

  const intake = await model.commands.parseIntake.run({
    text: "Check https://example.org/post?utm_source=x and https://example.org/post\nExtra note line",
  });
  expect(intake.ok).toBe(true);
  if (intake.ok) {
    expect(intake.data.items).toHaveLength(2);
    expect(intake.data.items[0]?.url).toBe("https://example.org/post");
    expect(intake.data.items[1]?.kind).toBe("text");
  }

  const commented = await model.commands.comment.run({ id: note?.code ?? "", text: "Great note!" });
  expect(commented.ok).toBe(true);

  const missing = await model.commands.show.run({ id: "nonexistent-code" });
  expect(missing.ok).toBe(false);
  if (!missing.ok) {
    expect(missing.error.code).toBe("not_found");
    expect(missing.error.nextStep).toBeTruthy();
  }

  device.dispose();
});

test("newChannel, addItem, connectMany, edit, remove, readFile, and transcript import/export work headlessly", async () => {
  const device = start(archive, { me: ME, city: CITY, residents: [ME], roles: ["coordinator"], offline: true, hangHost: true });
  const model = device.model<ArchiveModel>("archive");

  const c1 = await model.commands.newChannel.run({ title: "Research" });
  const c2 = await model.commands.newChannel.run({ title: "Highlights" });
  expect(c1.ok && c2.ok).toBe(true);
  if (!c1.ok || !c2.ok) return;

  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const addedImg = await model.commands.addItem.run({
    channel: c1.data.code,
    kind: "image",
    title: "Diagram",
    picture: { bytes: png, type: "image/png", w: 2, h: 2 },
  });
  expect(addedImg.ok).toBe(true);
  if (!addedImg.ok) return;

  const addedLink = await model.commands.addItem.run({
    channel: c1.data.code,
    kind: "link",
    title: "Spec",
    url: "https://example.org/spec",
  });
  expect(addedLink.ok).toBe(true);
  if (!addedLink.ok) return;

  const batch = await model.commands.connectMany.run({
    channels: [c2.data.code],
    targets: [addedImg.data.code, addedLink.data.code],
    on: true,
  });
  expect(batch.ok).toBe(true);
  if (batch.ok) {
    expect(batch.data.applied).toBe(2);
    expect(batch.data.skipped).toBe(0);
  }

  const edited = await model.commands.edit.run({ kind: "b", id: addedLink.data.code, key: "title", value: "Updated Spec" });
  expect(edited.ok).toBe(true);

  const shownImg = await model.commands.show.run({ id: addedImg.data.code });
  expect(shownImg.ok).toBe(true);
  const fileCid = shownImg.ok ? (shownImg.data.block?.pic ?? shownImg.data.files?.[0]?.file) : undefined;
  expect(fileCid).toBeTruthy();
  if (fileCid) {
    const read = await model.commands.readFile.run({ cid: fileCid });
    expect(read.ok).toBe(true);
    if (read.ok) expect(read.data.bytes).toEqual(png);
  }

  const hidden = await model.commands.remove.run({ id: addedLink.data.code, mode: "hide" });
  expect(hidden.ok).toBe(true);

  const dropped = await model.commands.remove.run({ id: c2.data.code });
  expect(dropped.ok).toBe(true);
  if (dropped.ok) expect(dropped.data.entity).toBe("channel");

  device.seed(ME, {
    type: "tape/take",
    key: "tk1",
    to: CITY,
    body: { event: "", title: "Talk", start: 1_000, end: 5_000, mime: "audio/webm", parts: [] },
  });
  const takeId = `${ME}~tk1`;
  const srt = "1\n00:00:01,000 --> 00:00:03,000\nHello archive\n\n2\n00:00:03,500 --> 00:00:05,000\nSecond line\n";
  const imported = await model.commands.importTranscript.run({ takeId, captions: srt });
  expect(imported.ok).toBe(true);
  if (imported.ok) expect(imported.data.segments).toBe(2);

  const expVtt = await model.commands.exportTranscript.run({ id: takeId, format: "vtt" });
  expect(expVtt.ok).toBe(true);
  if (expVtt.ok) {
    expect(expVtt.data.content).toContain("WEBVTT");
    expect(expVtt.data.content).toContain("Hello archive");
  }

  const expTxt = await model.commands.exportTranscript.run({ id: takeId, format: "txt" });
  expect(expTxt.ok).toBe(true);
  if (expTxt.ok) expect(expTxt.data.content).toContain("Second line");

  const prefRes = await model.commands.setPref.run({ space: "me", tidy: true, tr: "en" });
  expect(prefRes.ok).toBe(true);

  device.dispose();
});
