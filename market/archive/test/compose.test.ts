import { transcriptBytes } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { expect, test, vi } from "vitest";
import { idOf } from "../src/fold.ts";
import * as archive from "../src/index.ts";
import type { ArchiveModel } from "../src/model.ts";

const city = "did:zu:city";
const host = "did:zu:host";
const writer = "did:zu:editor";
const now = 10_000_000;
const event = `${host}~event`;
const take = `${writer}~talk`;
const slides = `${host}~slides`;
const photo = `${host}~photo`;
const markdown = "# How a clock keeps time\n\nAn introduction.\n\n## The clock @0:10 #1\n\nA comparison.\n\n![A table](slide:2)";
const articleInput = { channel: event, slides, recording: take, lang: "en", markdown };
const args = { ...articleInput, cover: photo };

async function setup(me = writer, originalText = true) {
  const speech = vi.fn(async () => ({ job: "unexpected" }));
  const device = start(archive, { city, me, residents: [host, writer], now, services: { stt: speech } });
  device.office("coordinator", [writer]);
  for (const key of ["event", "other"]) {
    device.seed(host, {
      type: "ev/event",
      key,
      to: city,
      at: 1,
      body: { title: key, about: "", start: 10_000, end: 200_000, place: "", tz: "UTC" },
    });
    device.seed(writer, { type: "ev/review", key: `${host}~${key}`, to: city, at: 2, body: { ok: true } });
  }
  const keep = async (bytes: Uint8Array, type: string) => {
    const { cid, ref, size } = await device.ctx.files.put(bytes, type);
    return { cid, size, type, blob: ref };
  };
  const audio = await keep(new Uint8Array([73, 68, 51, 3]), "audio/mpeg");
  const text = await keep(transcriptBytes({ segs: [{ t: 10_000, d: 5000, text: "Time", sp: "1" }] }), "application/json");
  device.seed(writer, {
    type: "tape/take",
    key: "talk",
    at: 210_000,
    to: city,
    body: {
      title: "Talk",
      event,
      start: 10_000,
      end: 200_000,
      ...(originalText ? { text: { file: text.cid, size: text.size, blob: text.blob } } : {}),
      parts: [{ n: 0, file: audio.cid, mime: audio.type, blob: audio.blob, size: audio.size, dur: 190_000, t0: 0, lv: "" }],
    },
  });
  const file = {
    ...(await keep(new Uint8Array([80, 75, 3, 4]), "application/vnd.openxmlformats-officedocument.presentationml.presentation")),
    name: "slides.pptx",
  };
  const image = await keep(new Uint8Array([255, 216, 255, 217]), "image/jpeg");
  const creator = [{ name: "Author" }];
  const deck = { event, kind: "file", title: "Original", pages: 3, file, creator };
  const cover = { event, kind: "image", title: "Stage", w: 1024, h: 768, file: image };
  for (const [key, body] of Object.entries({
    slides: deck,
    photo: cover,
    foreign: { ...deck, event: `${host}~other` },
    elsewhere: { ...cover, event: `${host}~other` },
    secret: { ...cover, private: true },
    notes: { ...deck, file: { ...file, type: "text/plain", name: "notes.txt" } },
  }))
    device.seed(host, { type: "arc/file", key, to: city, at: 211_000, body });
  const model = device.model<ArchiveModel>("archive");
  device.online(true);
  await device.settle();
  const original = () => [...device.records("arc/file"), ...device.records("tape/take")].map((r) => r.cid);
  const count = () => [device.records("arc/deck").length, device.records("arc/article").length];
  return { device, speech, model, compose: model.commands.composeArticle, original, count, file, creator, image, audio, text };
}

test("compose a public linked transcript and article from existing event assets without re-uploading or retriggering speech", async () => {
  const { device, model, compose, original, count, speech, file, creator, image } = await setup();
  const before = original();
  const snapshot = model.sources.archive.getSnapshot();
  expect([...snapshot.blocks.values()].map((b) => [b.ref, b.event, b.take, b.pending])).toEqual(
    expect.arrayContaining([
      [slides, idOf(event), "", false],
      [photo, idOf(event), "", false],
      [`${writer}~tape-talk`, idOf(event), take, false],
    ]),
  );
  expect(compose.confirm).toBe(true);
  const outcome = await compose.run(args);
  if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
  expect(outcome).toMatchObject({
    ok: true,
    data: { created: true, articleCreated: true, sections: 1, lang: "en", channelId: idOf(event) },
  });
  const { id, code, href } = outcome.data;
  expect(href).toBe(`/archive/b/${code}?article=en`);
  expect(count()).toEqual([1, 1]);
  const raw = device.records("arc/deck")[0];
  const ref = model.sources.archive.getSnapshot().blocks.get(id)?.ref ?? "";
  expect(id).toBe(idOf(ref));
  expect(raw?.body).toMatchObject({
    event,
    take,
    pages: 3,
    files: [file],
    creator,
    cover: { cid: image.cid, blob: image.blob },
    from: expect.arrayContaining([slides, photo]),
  });
  expect(device.records("arc/article")[0]?.body).toMatchObject({ deck: ref, lang: "en" });
  const world = model.sources.archive.getSnapshot();
  expect(world.blocks.get(id)?.articles).toBeUndefined();
  expect(world.blocks.get(idOf(`deck:${ref}`))?.articles?.get("en")?.sections[0]).toMatchObject({ t: 10_000, slide: 1 });
  expect(world.blocks.get(id)?.pic).toBe(image.cid);
  expect(original()).toEqual(before);
  expect(speech).not.toHaveBeenCalled();
  expect(device.records("arc/flip")).toHaveLength(0);
  const retry = await compose.run({ ...args, channel: idOf(event), slides: idOf(slides), recording: idOf(`${writer}~tape-talk`) });
  expect(retry).toMatchObject({ ok: true, data: { id, created: false, articleCreated: false } });
  expect((await compose.run({ ...args, markdown: markdown.replace("comparison", "replacement") })).ok).toBe(false);
  expect(count()).toEqual([1, 1]);
  expect(await compose.run({ ...args, lang: "zh-Hans", markdown: markdown.replace("A comparison.", "比较。") })).toMatchObject({
    ok: true,
    data: { id, created: false, articleCreated: true },
  });
  expect(count()).toEqual([1, 2]);
  expect(original()).toEqual(before);
  device.dispose();
});

test("article credits follow the edition across edits without crediting the replay or another language", async () => {
  const { device, model, compose, count } = await setup();
  const did = "did:web:translator.example";
  const agent = [{ model: "example-model", roleName: "Translation", with: [did] }];
  const translator = [{ did }];
  const contributor = [{ name: "Editor" }];
  const credits = { agent, translator, contributor };
  expect((await compose.run({ ...args, agent })).ok).toBe(false);
  expect((await compose.run({ channel: event, slides, recording: take, ...credits })).ok).toBe(false);
  expect(count()).toEqual([0, 0]);
  const outcome = await compose.run({ ...args, ...credits });
  if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
  const { id } = outcome.data;
  const world = () => model.sources.archive.getSnapshot();
  const ref = world().blocks.get(id)?.ref ?? "";
  const recap = () => world().blocks.get(idOf(`deck:${ref}`));
  const edition = () => recap()?.articleCredits?.get("en");
  expect(edition()).toMatchObject(credits);
  expect(world().blocks.get(id)?.agent).toBeUndefined();
  expect(device.records("arc/article")[0]?.body).toMatchObject(credits);
  expect(device.records("arc/deck")[0]?.body).not.toHaveProperty("agent");
  expect(await compose.run({ ...args, ...credits })).toMatchObject({ ok: true, data: { created: false, articleCreated: false } });
  expect((await compose.run({ ...args, ...credits, agent: [{ model: "example-model", roleName: "Drafting" }] })).ok).toBe(false);
  expect((await model.commands.saveArticle.run({ id, lang: "en", markdown, creator: [{ name: "Writer" }] })).ok).toBe(true);
  expect(edition()).toMatchObject(credits);
  expect((await model.commands.saveArticle.run({ id, lang: "fr", markdown })).ok).toBe(true);
  expect(recap()?.articleCredits?.get("fr")?.agent).toBeUndefined();
  expect((await model.commands.setCredits.run({ id, articleLanguage: "en", remove: ["translator"] })).ok).toBe(true);
  expect(edition()?.agent).toEqual([{ model: "example-model", roleName: "Translation" }]);
  expect(edition()?.translator).toBeUndefined();
  device.dispose();
});

test("resolve the actual recording and fail before writing anything for changed, private, mismatched, unsupported or malformed input", async () => {
  const { device, compose, count } = await setup();
  for (const changes of [
    { recording: "bad" },
    { recording: slides },
    { slides: `${host}~foreign` },
    { cover: `${host}~elsewhere` },
    { cover: `${host}~secret` },
    { cover: slides },
    { slides: `${host}~notes` },
    { channel: `${host}~other` },
    { markdown: "Just a note" },
    { lang: "" },
    { markdown: markdown.replace("0:10", "9:15") },
    { markdown: markdown.replace("slide:2", "slide:4") },
  ]) {
    expect((await compose.run({ ...args, ...changes })).ok, JSON.stringify(changes)).toBe(false);
    expect(count()).toEqual([0, 0]);
  }
  device.dispose();
});

test("reuses the deck through duplicate submissions and a later article, including explicit existing deck input", async () => {
  const { device, compose, count } = await setup();
  const input = { channel: event, recording: take, slides, cover: photo };
  const [a, b] = await Promise.all([compose.run(input), compose.run(input)]);
  if (!a.ok || !b.ok) throw new Error(JSON.stringify([a, b]));
  expect(a.data.id).toBe(b.data.id);
  expect(count()).toEqual([1, 0]);
  expect(await compose.run({ ...args, slides: a.data.code })).toMatchObject({ ok: true, data: { created: false, articleCreated: true } });
  expect(count()).toEqual([1, 1]);
  device.dispose();
});

test("rejects a viewer without event contribution rights", async () => {
  const { device, compose, count } = await setup("did:zu:outside");
  expect((await compose.run(args)).ok).toBe(false);
  expect(count()).toEqual([0, 0]);
  device.dispose();
});

test.each([{ scope: "polis" }, { scope: "link" }, { state: "cancelled" }])("never publishes on an unavailable event %j", async (fields) => {
  const { device, compose, count } = await setup();
  device.seed(host, {
    type: "ev/event",
    key: "event",
    to: city,
    at: 220_000,
    body: { title: "event", about: "", start: 10_000, end: 200_000, place: "", tz: "UTC", ...fields },
  });
  await device.settle();
  expect((await compose.run(args)).ok).toBe(false);
  expect(count()).toEqual([0, 0]);
  device.dispose();
});

test("a guest who joined can submit for moderation but cannot silently create a public transcript", async () => {
  const guest = "did:zu:outside";
  const { device, compose, count } = await setup(guest);
  device.seed(guest, { type: "ev/join", key: event, to: city, at: 5, body: {} });
  await device.settle();
  expect((await compose.run(args)).ok).toBe(false);
  expect(count()).toEqual([0, 0]);
  device.dispose();
});

test("a contributor must select an existing deck explicitly, even for matching materials", async () => {
  const { device, compose, count, file } = await setup();
  device.seed(host, {
    type: "arc/deck",
    key: "someone",
    at: 220_123,
    to: city,
    body: { event, take, title: "Another transcript", pages: 3, files: [file] },
  });
  await device.settle();
  expect(await compose.run({ ...args, title: "My title" })).toMatchObject({ ok: false, error: { code: "conflict" } });
  expect(count()).toEqual([1, 0]);
  expect(await compose.run({ ...articleInput, slides: `${host}~someone` })).toMatchObject({
    ok: true,
    data: { created: false, articleCreated: true },
  });
  expect(count()).toEqual([1, 1]);
  device.dispose();
});

test("pending writes report local storage and leave both linked records, without duplicates after a retry", async () => {
  const { device, compose, count } = await setup();
  device.online(false);
  const first = await compose.run(args);
  expect(first).toMatchObject({ ok: true, data: { pending: true, created: true, articleCreated: true } });
  expect(count()).toEqual([1, 1]);
  expect(await compose.run(args)).toMatchObject({ ok: true, data: { pending: true, created: false, articleCreated: false } });
  device.online(true);
  await device.settle();
  expect(await compose.run(args)).toMatchObject({ ok: true, data: { created: false, articleCreated: false, pending: false } });
  expect(count()).toEqual([1, 1]);
  device.dispose();
});

test("rechecking a previous article respects equivalent language tags and the approved photo and title", async () => {
  const { device, compose, count } = await setup();
  expect((await compose.run(args)).ok).toBe(true);
  for (const changes of [{ lang: "EN", markdown: markdown.replace("comparison", "duplicate") }, { title: "A new title" }])
    expect(await compose.run({ ...args, ...changes })).toMatchObject({ ok: false, error: { code: "conflict" } });
  expect(await compose.run(articleInput)).toMatchObject({ ok: false, error: { code: "conflict" } });
  expect(count()).toEqual([1, 1]);
  device.dispose();
});

test("an original English edition in a city pair cannot be eclipsed by a new article", async () => {
  const { device, compose, count, model } = await setup();
  const deck = await compose.run({ channel: event, slides, recording: take, cover: photo });
  if (!deck.ok) throw new Error(JSON.stringify(deck.error));
  const ref = model.sources.archive.getSnapshot().blocks.get(deck.data.id)?.ref ?? "";
  const file = await device.ctx.files.put(new Uint8Array([1, 2, 3]), "application/json");
  for (const lang of ["", "zh-Hans"])
    device.seed(city, {
      type: "arc/article",
      key: `${deck.data.id.slice(0, 32)}-${lang || "orig"}`,
      at: now + 1,
      to: city,
      body: { deck: ref, lang, file: file.cid, size: file.size, blob: file.ref },
    });
  await device.settle();
  expect(await compose.run(args)).toMatchObject({ ok: false, error: { code: "conflict" } });
  expect(count()).toEqual([1, 2]);
  device.dispose();
});

test("a manual save in the same device cannot race an article creation", async () => {
  const { device, model, compose, count } = await setup();
  const deck = await compose.run({ channel: event, slides, recording: take, cover: photo });
  if (!deck.ok) throw new Error(JSON.stringify(deck.error));
  const write = device.ctx.store.write.bind(device.ctx.store);
  let blocked: boolean | undefined;
  vi.spyOn(device.ctx.store, "write").mockImplementation(async (req) => {
    if (req.type === "arc/article" && blocked === undefined) {
      blocked = false;
      const other = await model.commands.saveArticle.run({
        id: deck.data.id,
        lang: "en",
        markdown: markdown.replace("comparison", "another"),
      });
      blocked = !other.ok;
    }
    return write(req);
  });
  expect((await compose.run(args)).ok).toBe(true);
  expect(blocked).toBe(true);
  expect(count()).toEqual([1, 1]);
  device.dispose();
});

test("a partial or stale recording manifest cannot be used to certify all the audio", async () => {
  const { compose, count, device } = await setup();
  expect(await compose.run({ ...args, expect: { parts: [] } })).toMatchObject({ ok: false, error: { code: "conflict" } });
  expect(count()).toEqual([0, 0]);
  device.dispose();
});

test.each([true, false])(
  "the linked article can add missing captions for readers without editing the recording (original transcript %s)",
  async (originalText) => {
    const { model, device, compose, original, speech, audio, text } = await setup(writer, originalText);
    const before = original();
    const input = {
      ...args,
      expect: { parts: [{ cid: audio.cid, offset: 0 }], ...(originalText ? { transcript: text.cid } : {}) },
      captions: [
        { t: 10_000, d: 5000, sp: "1", text: "Changed?" },
        { t: 40_000, d: 1300, sp: "1", text: "The next interval." },
        { t: 99_000, d: 1000, sp: "2", text: "The next chart." },
        { t: 147_000, d: 1200, sp: "1", text: "Discussion." },
        { t: 180_000, d: 500, sp: "2", text: "One final question." },
      ],
    };
    const written = await compose.run(input);
    if (!written.ok) throw new Error(JSON.stringify(written.error));
    expect(await compose.run(input)).toMatchObject({ ok: true, data: { articleCreated: false } });
    const read = (ref: string) => model.commands.readRange.run({ ref, part: "transcript" });
    const ref = model.sources.archive.getSnapshot().blocks.get(written.data.id)?.ref;
    if (!ref) throw new Error("Missing deck");
    const transcript = await read(ref);
    if (!transcript.ok) throw new Error(JSON.stringify(transcript.error));
    expect(transcript.data.content).toContain("One final question.");
    const exported = await model.commands.exportTranscript.run({ id: written.data.id, format: "srt" });
    expect(exported.ok && exported.data.content).toContain("One final question.");
    expect(transcript.data.content).toContain(originalText ? "Time" : "Changed?");
    if (originalText) expect(transcript.data.content).not.toContain("Changed?");
    const raw = await read(`${writer}~tape-talk`);
    if (raw.ok) expect(raw.data.content).not.toContain("One final question.");
    expect(original()).toEqual(before);
    expect(speech).not.toHaveBeenCalled();
    const updated = await model.commands.saveArticle.run({
      id: written.data.id,
      lang: "en",
      markdown: markdown.replace("comparison", "change"),
    });
    expect(updated.ok).toBe(true);
    const latest = await read(ref);
    expect(latest.ok && latest.data.content).toContain("The next chart.");
    device.as(host);
    await device.settle();
    expect(await read(ref)).toMatchObject({ ok: true, data: { content: expect.stringContaining("Discussion.") } });
    device.dispose();
  },
);

test("a ready recording with no transcript needs actual timed speech before an article is created", async () => {
  const { device, count, compose } = await setup(writer, false);
  expect((await compose.run(args)).ok).toBe(false);
  expect(count()).toEqual([0, 0]);
  device.dispose();
});

test("composing a slide transcript without markdown hydrates existing speech and triggers STT when untranscribed", async () => {
  const { device, compose, speech } = await setup(writer, false);
  const created = await compose.run({ channel: event, slides, recording: take });
  expect(created.ok).toBe(true);
  await device.settle();
  expect(speech).toHaveBeenCalled();
  device.dispose();
});
