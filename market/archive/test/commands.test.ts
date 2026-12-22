import { archiveMaterialsUnit, cell, checkUnit } from "@pol/app-kit";
import { checkCommandSchemas, checkCommandsOffline, start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import type { Ctx } from "../src/archive.ts";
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

test("a full lecture can be exported offline beyond the default command text limit", async () => {
  const device = start(archive, { me: ME, city: CITY, offline: true, hangHost: true });
  try {
    const { commands } = device.model<ArchiveModel>("archive");
    device.seed(ME, {
      type: "tape/take",
      key: "lecture",
      to: CITY,
      body: { event: "", title: "Lecture", start: 1000, end: 1_801_000, mime: "audio/webm", parts: [] },
    });
    const takeId = `${ME}~lecture`;
    const captions = Array.from({ length: 600 }, (_, i) => {
      const minute = String(Math.floor(i / 20)).padStart(2, "0");
      const second = String((i % 20) * 3).padStart(2, "0");
      const time = `00:${minute}:${second}`;
      return `${i + 1}\n${time},000 --> ${time},950\nA sentence with enough detail to follow the discussion, cue ${i + 1}.\n`;
    }).join("\n");
    expect(await commands.importTranscript.run({ takeId, captions })).toMatchObject({ ok: true, data: { segments: 600 } });
    for (const format of ["txt", "srt", "vtt"] as const) {
      const result = await commands.exportTranscript.run({ id: takeId, format });
      expect(result).toMatchObject({ ok: true, data: { segments: 600, format } });
      if (result.ok) {
        expect(result.data.content.length).toBeGreaterThan(20_000);
        expect(result.data.content.trimEnd()).toMatch(/cue 600\.$/);
      }
    }
  } finally {
    device.dispose();
  }
});

test("readFile returns local bytes by CID while the archive index is still loading", async () => {
  const status = cell({ ready: false });
  const device = start(
    {
      ...archive,
      apply(ctx: Ctx) {
        archive.apply({
          ...ctx,
          projections: { ...ctx.projections, register: (unit) => ({ ...ctx.projections.register(unit), status }) },
        });
      },
    },
    { me: ME, city: CITY, offline: true, hangHost: true },
  );
  try {
    const bytes = new Uint8Array([80, 75, 3, 4]);
    const { cid } = await device.ctx.files.put(bytes, "application/vnd.openxmlformats-officedocument.presentationml.presentation");
    const read = device.model<ArchiveModel>("archive").commands.readFile.run({ cid });
    await device.settle();
    expect(await Promise.race([read, Promise.resolve("blocked")])).toEqual({
      ok: true,
      data: { cid, bytes, byteLength: bytes.byteLength },
    });
  } finally {
    status.set({ ready: true });
    device.dispose();
  }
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
  expect(historyChan).toMatchObject({ title: "History", by: ME, owner: ME });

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

const OTHER = "did:zu:bob";

function expectCommandError(
  res: { readonly ok: boolean; readonly error?: { readonly code: string; readonly retryable: boolean; readonly nextStep?: string } },
  code: "forbidden" | "not_found" | "invalid",
): void {
  expect(res.ok).toBe(false);
  if (res.ok || !res.error) return;
  expect(res.error.code).toBe(code);
  expect(res.error.retryable).toBe(false);
  expect(typeof res.error.nextStep === "string" && res.error.nextStep.trim().length > 0).toBe(true);
}

test("a coordinator can list personal and city collections separately from their signer offline", async () => {
  const device = start(archive, { me: ME, city: CITY, residents: [ME], roles: ["coordinator"], offline: true, hangHost: true });
  const { commands } = device.model<ArchiveModel>("archive");
  const mine = await commands.newChannel.run({ title: "Notebook" });
  const city = await commands.newChannel.run({ title: "Exhibition", owner: CITY });
  expect(mine.ok && city.ok).toBe(true);
  if (!mine.ok || !city.ok) return;
  const cityCollection = { id: city.data.id, by: ME, owner: CITY };
  expect(await commands.channels.run({ by: ME })).toMatchObject({ ok: true, data: { count: 2 } });
  expect(await commands.channels.run({ by: CITY, owner: CITY })).toMatchObject({ ok: true, data: { count: 0 } });
  expect(await commands.channels.run({ by: ME, owner: CITY })).toMatchObject({
    ok: true,
    data: { channels: [cityCollection] },
  });
  expect(await commands.channels.run({ owner: ME })).toMatchObject({
    ok: true,
    data: { channels: [{ id: mine.data.id, by: ME, owner: ME }] },
  });
  expect(await commands.show.run({ id: city.data.id })).toMatchObject({ ok: true, data: { channel: cityCollection } });
  expectCommandError(await commands.newChannel.run({ title: "Other", owner: OTHER }), "forbidden");
  device.dispose();
});

test("a resident cannot create a city collection by selecting the city owner", async () => {
  const device = start(archive, { me: ME, city: CITY, residents: [ME], roles: [], offline: true, hangHost: true });
  const { commands } = device.model<ArchiveModel>("archive");
  expectCommandError(await commands.newChannel.run({ title: "Exhibition", owner: CITY }), "forbidden");
  expect(await commands.channels.run({})).toMatchObject({ ok: true, data: { count: 0 } });
  expect(await commands.newChannel.run({ title: "Notebook", owner: ME })).toMatchObject({ ok: true });
  device.dispose();
});

test("unauthorized archive writes return forbidden with retryable false and nextStep", async () => {
  const outsiderDevice = start(archive, { me: OTHER, city: CITY, residents: [ME], roles: [], offline: true, hangHost: true });
  outsiderDevice.seed(ME, {
    type: "arc/channel",
    key: "ch1",
    to: CITY,
    body: { title: "City Topic", about: "Residents only", status: "open" },
  });
  outsiderDevice.seed(ME, {
    type: "arc/item",
    key: "it1",
    to: CITY,
    body: { kind: "note", title: "Ada Note", text: "Hello city" },
  });
  outsiderDevice.seed(ME, {
    type: "arc/connect",
    key: "cn1",
    to: CITY,
    body: { chan: `${ME}~ch1`, to: `${ME}~it1` },
  });
  outsiderDevice.seed(ME, {
    type: "tape/take",
    key: "tk1",
    to: CITY,
    body: { event: "", title: "Ada Talk", start: 1_000, end: 5_000, mime: "audio/webm", parts: [] },
  });
  const outsider = outsiderDevice.model<ArchiveModel>("archive");

  const chans = await outsider.commands.channels.run({});
  expect(chans.ok).toBe(true);
  if (!chans.ok) return;
  const chanCode = chans.data.channels[0]?.code ?? "";
  const list = await outsider.commands.list.run({ channel: chanCode });
  expect(list.ok).toBe(true);
  if (!list.ok) return;
  const blockCode = list.data.blocks[0]?.code ?? "";

  expectCommandError(await outsider.commands.newChannel.run({ title: "Collection", set: true }), "forbidden");
  expectCommandError(await outsider.commands.addItem.run({ channel: chanCode, kind: "text", body: "Unauthorized" }), "forbidden");
  expectCommandError(await outsider.commands.edit.run({ kind: "b", id: blockCode, key: "title", value: "Hijack" }), "forbidden");
  expectCommandError(await outsider.commands.edit.run({ kind: "c", id: chanCode, key: "title", value: "Hijack" }), "forbidden");
  expectCommandError(await outsider.commands.remove.run({ id: blockCode, mode: "drop" }), "forbidden");
  expectCommandError(await outsider.commands.remove.run({ id: chanCode }), "forbidden");
  expectCommandError(await outsider.commands.comment.run({ id: blockCode, text: "Outsider comment" }), "forbidden");
  expectCommandError(await outsider.commands.reorder.run({ channel: chanCode, id: blockCode }), "forbidden");
  expectCommandError(
    await outsider.commands.importTranscript.run({
      takeId: `${ME}~tk1`,
      captions: "1\n00:00:01,000 --> 00:00:02,000\nUnauthorized\n",
    }),
    "forbidden",
  );
  outsiderDevice.dispose();

  const signedOutDevice = start(archive, { me: "", city: CITY, residents: [ME], roles: [], offline: true, hangHost: true });
  signedOutDevice.seed(ME, {
    type: "arc/channel",
    key: "ch1",
    to: CITY,
    body: { title: "City Topic", about: "", status: "open" },
  });
  signedOutDevice.seed(ME, {
    type: "arc/item",
    key: "it1",
    to: CITY,
    body: { kind: "link", title: "Spec", url: "https://example.org" },
  });
  const signedOut = signedOutDevice.model<ArchiveModel>("archive");
  expectCommandError(await signedOut.commands.newChannel.run({ title: "Signed Out" }), "forbidden");
  expectCommandError(await signedOut.commands.fillCard.run({ id: "missing" }), "forbidden");
  signedOutDevice.dispose();
});

test("missing archive IDs and targets return not_found with retryable false and nextStep", async () => {
  const device = start(archive, { me: ME, city: CITY, residents: [ME], roles: ["coordinator"], offline: true, hangHost: true });
  const model = device.model<ArchiveModel>("archive");

  const c1 = await model.commands.newChannel.run({ title: "Alpha" });
  const c2 = await model.commands.newChannel.run({ title: "Beta" });
  expect(c1.ok && c2.ok).toBe(true);
  if (!c1.ok || !c2.ok) return;

  const b1 = await model.commands.addItem.run({ channel: c1.data.code, kind: "text", body: "In Alpha" });
  const b2 = await model.commands.addItem.run({ channel: c2.data.code, kind: "text", body: "In Beta" });
  expect(b1.ok && b2.ok).toBe(true);
  if (!b1.ok || !b2.ok) return;

  expectCommandError(await model.commands.reorder.run({ channel: c1.data.code, id: "missing-item" }), "not_found");
  expectCommandError(await model.commands.reorder.run({ channel: c1.data.code, id: b1.data.code, before: "missing-before" }), "not_found");
  expectCommandError(await model.commands.reorder.run({ channel: c1.data.code, id: b2.data.code }), "not_found");
  expectCommandError(
    await model.commands.importTranscript.run({
      takeId: `${ME}~missing-take`,
      captions: "1\n00:00:01,000 --> 00:00:02,000\nLine\n",
    }),
    "not_found",
  );
  expectCommandError(await model.commands.transcribe.run({ takeId: `${ME}~missing-take` }), "not_found");
  expectCommandError(await model.commands.translate.run({ takeId: `${ME}~missing-take`, lang: "zh-Hans" }), "not_found");
  expectCommandError(await model.commands.parseIntake.run({ text: "https://example.org", channel: "missing-channel" }), "not_found");
  expectCommandError(await model.commands.connectMany.run({ channels: [c1.data.code], targets: ["missing-target"] }), "not_found");
  expectCommandError(await model.commands.readFile.run({ cid: "missing-cid" }), "not_found");

  device.dispose();
});

test("malformed archive inputs return invalid with retryable false and nextStep", async () => {
  const device = start(archive, { me: ME, city: CITY, residents: [ME], roles: ["coordinator"], offline: true, hangHost: true });
  const model = device.model<ArchiveModel>("archive");

  const chan = await model.commands.newChannel.run({ title: "Inputs" });
  expect(chan.ok).toBe(true);
  if (!chan.ok) return;

  const note = await model.commands.addItem.run({ channel: chan.data.code, kind: "text", body: "Valid note" });
  expect(note.ok).toBe(true);
  if (!note.ok) return;

  device.seed(ME, {
    type: "tape/take",
    key: "tk-bad",
    to: CITY,
    body: { event: "", title: "Talk", start: 1_000, end: 5_000, mime: "audio/webm", parts: [] },
  });

  expectCommandError(await model.commands.newChannel.run({ title: "   " }), "invalid");
  expectCommandError(await model.commands.addItem.run({ channel: chan.data.code, kind: "link", url: "not-a-valid-url" }), "invalid");
  expectCommandError(await model.commands.addItem.run({ channel: chan.data.code, kind: "text", body: "   " }), "invalid");
  expectCommandError(
    await model.commands.addItem.run({ channel: chan.data.code, kind: "file", bytes: new Uint8Array([]), type: "application/pdf" }),
    "invalid",
  );
  expectCommandError(await model.commands.comment.run({ id: note.data.code, text: "   " }), "invalid");
  expectCommandError(
    await model.commands.importTranscript.run({ takeId: `${ME}~tk-bad`, captions: "not valid srt or vtt captions" }),
    "invalid",
  );
  expectCommandError(await model.commands.edit.run({ kind: "c", id: chan.data.code, key: "body", value: "nope" }), "invalid");
  expectCommandError(await model.commands.edit.run({ kind: "c", id: chan.data.code, key: "status", value: "bogus" }), "invalid");

  device.dispose();
});

test("archive show, design, channels, list, search, and parseIntake enforce ret schemas and cursor pagination", async () => {
  const device = start(archive, { me: ME, city: CITY, residents: [ME], roles: ["coordinator"] });
  device.serve("ai", async (call) => {
    if (call === "chat") return { text: '{"summary":"Tidied"}', model: "deepseek", tokens: 12, cut: false };
    return {};
  });
  const model = device.model<ArchiveModel>("archive");

  for (const spec of Object.values(model.commands)) {
    expect(spec.ret).toBeDefined();
  }

  const c1 = await model.commands.newChannel.run({ title: "Chan One" });
  const c2 = await model.commands.newChannel.run({ title: "Chan Two" });
  const c3 = await model.commands.newChannel.run({ title: "Chan Three" });
  expect(c1.ok && c2.ok && c3.ok).toBe(true);
  if (!c1.ok || !c2.ok || !c3.ok) return;

  const chPage1 = await model.commands.channels.run({ limit: 2 });
  expect(chPage1.ok).toBe(true);
  if (!chPage1.ok) return;
  expect(chPage1.data.channels).toHaveLength(2);
  expect(chPage1.data.nextCursor).toBeTruthy();
  const chPage2 = await model.commands.channels.run({ limit: 2, cursor: chPage1.data.nextCursor ?? "" });
  expect(chPage2.ok).toBe(true);
  if (!chPage2.ok) return;
  expect(chPage2.data.channels).toHaveLength(1);
  expect(chPage2.data.nextCursor).toBeUndefined();

  const b1 = await model.commands.addItem.run({ channel: c1.data.code, kind: "text", title: "Topic A", body: "Alpha match" });
  const b2 = await model.commands.addItem.run({ channel: c1.data.code, kind: "text", title: "Topic B", body: "Beta match" });
  const b3 = await model.commands.addItem.run({ channel: c1.data.code, kind: "text", title: "Topic C", body: "Gamma match" });
  expect(b1.ok && b2.ok && b3.ok).toBe(true);
  if (!b1.ok || !b2.ok || !b3.ok) return;

  const listPage1 = await model.commands.list.run({ channel: c1.data.code, limit: 2 });
  expect(listPage1.ok).toBe(true);
  if (!listPage1.ok) return;
  expect(listPage1.data.blocks).toHaveLength(2);
  expect(listPage1.data.nextCursor).toBeTruthy();
  const listPage2 = await model.commands.list.run({ channel: c1.data.code, limit: 2, cursor: listPage1.data.nextCursor ?? "" });
  expect(listPage2.ok).toBe(true);
  if (!listPage2.ok) return;
  expect(listPage2.data.blocks).toHaveLength(1);
  expect(listPage2.data.nextCursor).toBeUndefined();

  const searchPage1 = await model.commands.search.run({ query: "match", limit: 2 });
  expect(searchPage1.ok).toBe(true);
  if (!searchPage1.ok) return;
  expect(searchPage1.data.items).toHaveLength(2);
  expect(searchPage1.data.nextCursor).toBe("2");
  const searchPage2 = await model.commands.search.run({ query: "match", limit: 2, cursor: searchPage1.data.nextCursor ?? "" });
  expect(searchPage2.ok).toBe(true);
  if (!searchPage2.ok) return;
  expect(searchPage2.data.items).toHaveLength(1);
  expect(searchPage2.data.nextCursor).toBeUndefined();

  const chanShow1 = await model.commands.show.run({ id: c1.data.code, limit: 2 });
  expect(chanShow1.ok).toBe(true);
  if (!chanShow1.ok) return;
  expect(chanShow1.data.entity).toBe("channel");
  expect(chanShow1.data.items).toHaveLength(2);
  expect(chanShow1.data.nextCursor).toBeTruthy();
  const chanShow2 = await model.commands.show.run({ id: c1.data.code, limit: 2, cursor: chanShow1.data.nextCursor ?? "" });
  expect(chanShow2.ok).toBe(true);
  if (!chanShow2.ok) return;
  expect(chanShow2.data.items).toHaveLength(1);
  expect(chanShow2.data.nextCursor).toBeUndefined();

  await model.commands.comment.run({ id: b1.data.code, text: "First comment" });
  await model.commands.comment.run({ id: b1.data.code, text: "Second comment" });
  await model.commands.comment.run({ id: b1.data.code, text: "Third comment" });
  const blockShow1 = await model.commands.show.run({ id: b1.data.code, limit: 2 });
  expect(blockShow1.ok).toBe(true);
  if (!blockShow1.ok) return;
  expect(blockShow1.data.entity).toBe("block");
  expect(blockShow1.data.comments).toHaveLength(2);
  expect(blockShow1.data.nextCursor).toBeTruthy();
  const blockShow2 = await model.commands.show.run({ id: b1.data.code, limit: 2, cursor: blockShow1.data.nextCursor ?? "" });
  expect(blockShow2.ok).toBe(true);
  if (!blockShow2.ok) return;
  expect(blockShow2.data.comments).toHaveLength(1);
  expect(blockShow2.data.nextCursor).toBeUndefined();

  const intake1 = await model.commands.parseIntake.run({
    text: "https://example.org/a\nhttps://example.org/b\nhttps://example.org/c",
    limit: 2,
  });
  expect(intake1.ok).toBe(true);
  if (!intake1.ok) return;
  expect(intake1.data.items).toHaveLength(2);
  expect(intake1.data.nextCursor).toBe("2");
  const intake2 = await model.commands.parseIntake.run({
    text: "https://example.org/a\nhttps://example.org/b\nhttps://example.org/c",
    limit: 2,
    cursor: intake1.data.nextCursor ?? "",
  });
  expect(intake2.ok).toBe(true);
  if (!intake2.ok) return;
  expect(intake2.data.items).toHaveLength(1);
  expect(intake2.data.nextCursor).toBeUndefined();

  const designed = await model.commands.design.run({ payload: { mode: "minutes", title: "Notes", text: "Hello" } });
  expect(designed.ok).toBe(true);
  if (designed.ok) expect(designed.data.result).toEqual({ summary: "Tidied" });

  device.dispose();
});

test("discovery and search open the same material and pin subsequent reads to its version", async ({ onTestFinished }) => {
  const device = start(archive, { me: ME, city: CITY, residents: [ME], offline: true, hangHost: true });
  onTestFinished(() => device.dispose());
  const { commands } = device.model<ArchiveModel>("archive");
  const ref = `${ME}~source`;
  device.seed(ME, { type: "arc/item", key: "source", to: CITY, body: { kind: "note", title: "Orbit", text: "Moon phases" } });
  const found = await commands.search.run({ query: "moon" });
  if (!found.ok || !found.data.items[0]) throw new Error("Missing material");
  const hit = found.data.items[0];
  expect(hit).toMatchObject({ ref, version: expect.any(String), href: expect.stringMatching(/^\/archive\/b\/orbit-/) });
  const { href, version } = hit;
  expect(await commands.index.run({ query: "moon" })).toMatchObject({ ok: true, data: { items: [{ href, ref, version }] } });
  expect(await commands.readRange.run({ ref, version })).toMatchObject({ ok: true, data: { content: "Moon phases" } });
  device.seed(ME, { type: "arc/edit", key: ref, to: CITY, body: { body: "Revised" } });
  expect(await commands.readRange.run({ ref, version })).toMatchObject({ ok: false, error: { code: "conflict", field: "version" } });
});

test("invalid search pagination is distinguishable from no matches", async ({ onTestFinished }) => {
  const device = start(archive, { me: ME, city: CITY, offline: true, hangHost: true });
  onTestFinished(() => device.dispose());
  const { commands } = device.model<ArchiveModel>("archive");
  const query = "absent";
  expect(await commands.search.run({ query })).toMatchObject({
    ok: true,
    data: { items: [], lines: [], hasMore: false, incomplete: false, syncing: true },
  });
  for (const limit of [0, -1]) {
    expect(await commands.search.run({ query, limit })).toMatchObject({
      ok: false,
      error: { code: "invalid", field: "limit", nextStep: expect.any(String) },
    });
  }
  for (const cursor of ["bad", "-1", "3"]) {
    expect(await commands.search.run({ query, cursor })).toMatchObject({
      ok: false,
      error: { code: "invalid", field: "cursor", nextStep: expect.stringContaining("archive.search") },
    });
  }
});

test("archive index pages by full reference and refuses stale cursors and changed sources", async ({ onTestFinished }) => {
  const device = start(archive, { me: ME, city: CITY, residents: [ME], roles: ["coordinator"], offline: true, hangHost: true });
  onTestFinished(() => device.dispose());
  const { commands } = device.model<ArchiveModel>("archive");
  const key = "note".repeat(120);
  const ref = `${ME}~${key}`;
  const text = `α🚲中d${"UNSELECTED".repeat(1500)}`;
  for (const name of ["before", key]) {
    device.seed(ME, { type: "arc/item", key: name, at: name === key ? 20 : 10, to: CITY, body: { kind: "note", title: "Reading", text } });
  }
  const list = await commands.list.run({});
  expect(list).toMatchObject({ ok: true, data: { count: 2, blocks: [{ body: text }, { body: text }] } });
  const first = await commands.index.run({ limit: 1 });
  expect(first).toMatchObject({ ok: true, data: { count: 1, hasMore: true, items: [{ ref, kind: "text", title: "Reading" }] } });
  if (!first.ok || !first.data.nextCursor || !first.data.items[0]) throw new Error("Missing first page");
  const { id, version } = first.data.items[0];
  const cursor = first.data.nextCursor;
  expect(cursor).toContain(ref);
  expect(JSON.stringify(first)).not.toContain("UNSELECTED");
  expect(first.data.items[0]).not.toHaveProperty("body");
  expect(await commands.index.run({ cursor })).toMatchObject({
    ok: true,
    data: { count: 1, snapshot: first.data.snapshot, hasMore: false, items: [{ ref: `${ME}~before` }] },
  });
  expectCommandError(await commands.index.run({ cursor: cursor.slice(0, -1) }), "invalid");
  expectCommandError(await commands.index.run({ limit: 0 }), "invalid");
  expectCommandError(await commands.index.run({ cursor: "offset:1" }), "invalid");
  expect(await commands.readRange.run({ ref, version, offset: 1, limit: 2 })).toMatchObject({
    ok: true,
    data: { id, ref, version, offset: 1, end: 3, content: "🚲中", nextOffset: 3 },
  });
  expect(await commands.readRange.run({ ref: id, version, offset: 3, limit: 1 })).toMatchObject({
    ok: true,
    data: { id, ref, version, offset: 3, end: 4, content: "d", nextOffset: 4 },
  });
  const bounded = await commands.readRange.run({ ref, limit: 5_000 });
  expect(bounded).toMatchObject({ ok: true, data: { offset: 0, end: 2000, nextOffset: 2000, hasMore: true } });
  if (!bounded.ok) throw new Error("Range failed");
  expect([...bounded.data.content]).toHaveLength(2000);
  expectCommandError(await commands.readRange.run({ ref, offset: -1 }), "invalid");
  expectCommandError(await commands.readRange.run({ ref, offset: 99_999 }), "invalid");
  expectCommandError(await commands.readRange.run({ ref, limit: 0 }), "invalid");
  expectCommandError(await commands.readRange.run({ ref: "missing" }), "not_found");
  expectCommandError(await commands.readRange.run({ ref, chapter: 1, page: 2 }), "invalid");
  expectCommandError(await commands.readRange.run({ ref, fromMs: 10, toMs: 9 }), "invalid");
  expectCommandError(await commands.readRange.run({ ref, part: "body", page: 2 }), "invalid");
  device.seed(ME, { type: "arc/edit", key: ref, to: CITY, body: { body: "Second version" } });
  expect(await commands.index.run({ cursor })).toMatchObject({ ok: false, error: { code: "conflict", field: "cursor" } });
  expect(await commands.readRange.run({ ref, version })).toMatchObject({ ok: false, error: { code: "conflict", field: "version" } });
  expect(await commands.readRange.run({ ref })).toMatchObject({
    ok: true,
    data: { ref, content: "Second version", version: expect.not.stringMatching(version), hasMore: false },
  });
});

test("archive discovery and ranges enforce the viewer's current visibility before filtering or returning data", async ({
  onTestFinished,
}) => {
  const device = start(archive, { me: OTHER, city: CITY, residents: [ME], roles: [], offline: true, hangHost: true });
  onTestFinished(() => device.dispose());
  const { commands } = device.model<ArchiveModel>("archive");
  const ref = `${ME}~private`;
  device.seed(ME, {
    type: "arc/item",
    key: "private",
    to: CITY,
    body: { kind: "note", title: "Only me", text: "Confidential", private: true },
  });
  expect(await commands.list.run({ includeHidden: true })).toMatchObject({ ok: true, data: { count: 0, blocks: [] } });
  expectCommandError(await commands.show.run({ id: ref }), "forbidden");
  expect(await commands.index.run({ query: "Confidential" })).toMatchObject({ ok: true, data: { count: 0, items: [] } });
  expectCommandError(await commands.readRange.run({ ref }), "forbidden");
  expectCommandError(await commands.readRange.run({ ref, version: "old" }), "forbidden");
});

test("archive index lowers its page size for long references and returns a usable cursor for every page", async ({ onTestFinished }) => {
  const device = start(archive, { me: ME, city: CITY, residents: [ME], offline: true, hangHost: true });
  onTestFinished(() => device.dispose());
  const { commands } = device.model<ArchiveModel>("archive");
  const expected = new Set<string>();
  for (let i = 0; i < 60; i++) {
    const key = String(i).padStart(512, "x");
    expected.add(`${ME}~${key}`);
    device.seed(ME, { type: "arc/item", key, to: CITY, at: 1, body: { kind: "note", title: "文".repeat(120), text: "Test" } });
  }
  let cursor: string | undefined;
  do {
    const page = await commands.index.run({ limit: 1000, ...(cursor ? { cursor } : {}) });
    if (!page.ok) throw new Error(page.error.messageKey);
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(16 * 1024);
    expect(page.data.count).toBeGreaterThan(0);
    expect(page.data.count).toBeLessThan(20);
    for (const item of page.data.items) expect(expected.delete(item.ref)).toBe(true);
    cursor = page.data.nextCursor;
    if (cursor) expect(cursor).toContain(page.data.items.at(-1)?.ref);
  } while (cursor);
  expect(expected.size).toBe(0);
});

const PNG_800_400 = new Uint8Array([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 3, 32, 0, 0, 1, 144, 8, 2, 0, 0, 0,
]);
const PNG_600_300 = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 2, 88, 0, 0, 1, 44, 8, 2, 0, 0, 0]);

test("publishArticle creates standalone Articles idempotently, updates about/figures while preserving first publishedAt, and supports hide/open recovery across devices", async ({
  onTestFinished,
}) => {
  const startAt = 1_700_000_000_000;
  const authorDid = "did:web:ada.example";
  const device = start(archive, { me: authorDid, city: CITY, residents: [authorDid], now: startAt, offline: true, hangHost: true });
  onTestFinished(() => device.dispose());
  const model = device.model<ArchiveModel>("archive");
  const publishArticle = (
    model.commands as unknown as {
      publishArticle?: {
        run: (args: Record<string, unknown>) => Promise<{ ok: boolean; data?: Record<string, unknown>; error?: unknown }>;
      };
    }
  ).publishArticle;
  expect(publishArticle).toBeDefined();
  if (!publishArticle) return;

  const initialManuscript = {
    title: "Field Notes on Civic Software",
    sections: [
      {
        t: 0,
        slide: 0,
        paragraphs: [
          { t: 0, text: "Opening paragraph without a section heading or summary." },
          {
            t: 0,
            kind: "figure",
            photo: "fig-diagram",
            text: "Architecture sketch",
            alt: "Three local-first layers",
          },
        ],
      },
      {
        t: 0,
        slide: 0,
        title: "Second Section",
        paragraphs: [{ t: 0, text: "Body prose in section two." }],
      },
    ],
  };

  const first = await publishArticle.run({
    work: "article-civic-notes",
    lang: "en",
    manuscript: JSON.stringify(initialManuscript),
    figures: [{ photo: "fig-diagram", bytes: PNG_800_400, type: "image/png", title: "Architecture sketch" }],
    cover: { bytes: PNG_600_300, type: "image/png" },
  });
  expect(first).toMatchObject({
    ok: true,
    data: {
      work: "article-civic-notes",
      lang: "en",
      created: true,
    },
  });
  if (!first.ok || !first.data) return;
  const firstCode = String(first.data.code);
  const firstId = String(first.data.id);

  const firstRecord = device.records("arc/article").at(-1);
  expect(firstRecord).toMatchObject({
    header: {
      by: authorDid,
      key: "article-civic-notes:en",
      at: startAt,
    },
    body: {
      kind: "article",
      work: "article-civic-notes",
      title: "Field Notes on Civic Software",
      lang: "en",
      publishedAt: startAt,
      creator: [{ did: authorDid, roleName: "Author" }],
      cover: { type: "image/png", w: 600, h: 300, blob: expect.any(Object) },
    },
  });
  expect(firstRecord?.body).not.toHaveProperty("event");
  expect(firstRecord?.body).not.toHaveProperty("slides");
  const fileCountAfterFirst = device.records("arc/file").length;
  expect(fileCountAfterFirst).toBe(1);

  const retry = await publishArticle.run({
    work: "article-civic-notes",
    lang: "en",
    manuscript: JSON.stringify(initialManuscript),
    figures: [{ photo: "fig-diagram", bytes: PNG_800_400, type: "image/png", title: "Architecture sketch" }],
    cover: { bytes: PNG_600_300, type: "image/png" },
  });
  expect(retry).toMatchObject({
    ok: true,
    data: { id: firstId, code: firstCode, work: "article-civic-notes", created: false },
  });
  expect(device.records("arc/file")).toHaveLength(fileCountAfterFirst);

  const readMats = async () =>
    checkUnit(archiveMaterialsUnit(CITY), await device.ctx.store.query({ to: CITY })).resolve(device.ctx.city.now()).archiveMaterials;
  const mats1 = await readMats();
  expect(mats1.filter((m) => m.ref === "work:article-civic-notes")).toHaveLength(1);

  device.tick(60_000);
  const updatedManuscript = {
    title: "Field Notes on Civic Software (Revised)",
    lead: "Updated lead summary for readers.",
    sections: [
      {
        t: 0,
        slide: 0,
        title: "Revised Opening",
        paragraphs: [
          { t: 0, text: "Updated opening prose." },
          {
            t: 0,
            kind: "figure",
            photo: "fig-diagram",
            text: "Updated caption",
            alt: "Three local-first layers",
          },
        ],
      },
    ],
  };
  const updated = await publishArticle.run({
    work: "article-civic-notes",
    lang: "en",
    manuscript: JSON.stringify(updatedManuscript),
    figures: [{ photo: "fig-diagram", bytes: PNG_800_400, type: "image/png", title: "Architecture sketch" }],
    cover: { bytes: PNG_600_300, type: "image/png" },
  });
  expect(updated).toMatchObject({
    ok: true,
    data: { id: firstId, code: firstCode, work: "article-civic-notes", created: false },
  });
  expect(device.records("arc/file")).toHaveLength(fileCountAfterFirst);
  const latestRecord = device.records("arc/article").at(-1);
  expect(latestRecord).toMatchObject({
    header: {
      key: "article-civic-notes:en",
      at: startAt + 60_000,
    },
    body: {
      kind: "article",
      work: "article-civic-notes",
      title: "Field Notes on Civic Software (Revised)",
      about: "Updated lead summary for readers.",
      publishedAt: startAt,
    },
  });

  device.tick(10_000);
  const hidden = await model.commands.remove.run({ id: "work:article-civic-notes", mode: "hide" });
  expect(hidden).toMatchObject({ ok: true, data: { mode: "hide" } });
  expect(device.records("arc/mark").at(-1)?.body).toEqual({ to: "hide" });
  expect((await readMats()).filter((m) => m.ref === "work:article-civic-notes")).toHaveLength(0);
  const listedForOwner = await model.commands.list.run({});
  expect(listedForOwner.ok && listedForOwner.data.blocks.find((b) => b.kind === "article")?.state).toBe("hide");
  device.as("did:web:visitor.example", []);
  const listedForVisitor = await model.commands.list.run({});
  expect(listedForVisitor.ok && listedForVisitor.data.blocks.filter((b) => b.kind === "article")).toEqual([]);
  expect(await model.commands.show.run({ id: firstId })).toMatchObject({ ok: false });
  device.as(authorDid, []);

  const allHeld = await device.ctx.store.query({ to: CITY });
  const resolvedOwn = checkUnit(archiveMaterialsUnit(CITY, authorDid), allHeld).resolve(device.ctx.city.now());
  expect(resolvedOwn.ownPrivateMaterials.find((m) => m.ref === "work:article-civic-notes")).toBeUndefined();
  const hiddenOwn = resolvedOwn.ownHiddenMaterials.find((m) => m.ref === "work:article-civic-notes");
  expect(hiddenOwn).toBeDefined();
  expect((hiddenOwn?.article as { readonly hidden?: boolean } | undefined)?.hidden).toBe(true);

  const deviceB = start(archive, {
    me: authorDid,
    city: CITY,
    residents: [authorDid],
    now: startAt + 80_000,
    offline: true,
    hangHost: true,
  });
  onTestFinished(() => deviceB.dispose());
  for (const rec of allHeld) {
    if (rec.header.body === null) continue;
    deviceB.seed(rec.header.by, {
      type: rec.header.type,
      key: rec.header.key,
      to: rec.header.to ?? CITY,
      at: Number(rec.header.at),
      body: rec.body as ValueMap,
    });
  }
  const latestFileCid = String((latestRecord?.body as { readonly file?: string } | undefined)?.file ?? "");
  const manuscriptBytes = await device.ctx.files.read(latestFileCid);
  if (manuscriptBytes) await deviceB.ctx.files.put(manuscriptBytes, "application/json");
  await deviceB.settle();

  const modelB = deviceB.model<ArchiveModel>("archive");
  await modelB.loadTapes?.([firstId]);
  await deviceB.settle();
  const blockOnB = modelB.sources.archive.getSnapshot().blocks.get(firstId);
  expect(blockOnB?.state).toBe("hide");
  expect(blockOnB?.articles?.get("en")?.title).toBe("Field Notes on Civic Software (Revised)");

  const reopened = await modelB.commands.remove.run({ id: "work:article-civic-notes", mode: "open" });
  expect(reopened).toMatchObject({ ok: true, data: { mode: "open" } });
  const matsOnB = checkUnit(archiveMaterialsUnit(CITY), await deviceB.ctx.store.query({ to: CITY })).resolve(
    deviceB.ctx.city.now(),
  ).archiveMaterials;
  expect(matsOnB.filter((m) => m.ref === "work:article-civic-notes")).toHaveLength(1);
});
