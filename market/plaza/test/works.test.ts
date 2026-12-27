import { archiveCreatorKey, recapBlockId, unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { expect, onTestFinished, test, vi } from "vitest";
import * as archive from "../../archive/src/index.ts";
import { parseArticleManuscript, parseArticlePreview } from "../src/feed.ts";
import * as plaza from "../src/index.ts";
import type { PlazaModel } from "../src/model.ts";
import { recommend } from "../src/recommend.ts";
import { editionOf, materialWorks } from "../src/works.ts";

const city = "did:zu:city";
const host = "did:zu:host";
const owner = "did:zu:owner";
const event = `${host}~opening`;
const deck = `${owner}~notes`;
const now = Date.UTC(2026, 0, 1);
const photo = (key: string, at: number, attrs: Record<string, unknown> = {}) => ({
  type: "arc/file",
  key,
  to: city,
  at,
  body: { title: key, event, kind: "image", file: { cid: key, type: "image/jpeg", size: 80 }, w: 350, h: 210, ...attrs },
});

function open(shared: boolean, extraResidents: readonly string[] = []) {
  const device = start(
    {
      grants: plaza.grants,
      apply(ctx) {
        if (shared) archive.apply(ctx as never);
        plaza.apply(ctx as never);
      },
    },
    { city, me: host, residents: [host, owner, ...extraResidents], roles: ["coordinator"], now, offline: true, hangHost: true },
  );
  const model = device.model<PlazaModel>("plaza");
  const read = vi.spyOn(device.ctx.files, "read");
  onTestFinished(() => {
    read.mockRestore();
    device.dispose();
    expect(device.activeUnits()).toBe(0);
  });
  device.seed(host, {
    type: "ev/event",
    key: "opening",
    to: city,
    at: now - 90,
    body: { title: "Meeting", start: now - 80, end: now - 70, place: "Hall", about: "" },
  });
  const works = () => model.sources.plaza.getSnapshot().works;
  return { device, commands: model.commands, read, works };
}

test.each([false, true])("works preserve attribution, editions, ordering and visibility with Archive mounted = %s", async (shared) => {
  const { device, commands, read, works } = open(shared);
  device.seed(owner, photo("gallery", now - 20));
  device.seed(owner, photo("private", now - 18, { private: true }));
  device.seed(owner, photo("removed", now - 17));
  device.seed(owner, { type: "arc/mark", key: `${owner}~removed`, to: city, body: { to: "drop" } });
  device.seed(
    owner,
    photo("film", now - 10, {
      kind: "video",
      file: { cid: "film", type: "video/mp4", size: 120 },
      cover: { cid: "poster", type: "image/jpeg", size: 40, w: 350, h: 210 },
      dur: 5300,
    }),
  );
  device.seed(owner, {
    type: "arc/deck",
    key: "notes",
    to: city,
    at: now - 30,
    body: {
      event,
      title: "Slides",
      pages: 2,
      files: [{ cid: "slides", type: "application/pdf", size: 32 }],
      creator: [{ name: "Slides author" }],
    },
  });
  device.seed(owner, {
    type: "arc/article",
    key: "original",
    to: city,
    at: now - 15,
    body: { deck, lang: "en", file: "english", size: 25, creator: [{ name: "Speaker" }] },
  });
  device.seed(owner, {
    type: "arc/article",
    key: "translated",
    to: city,
    at: now - 2,
    body: { deck, lang: "zh-Hans", file: "chinese", size: 40, creator: [{ name: "Editor" }] },
  });
  device.seed("did:zu:visitor", {
    type: "arc/article",
    key: "untrusted",
    to: city,
    at: now - 1,
    body: { deck, lang: "fr", file: "other", size: 20 },
  });
  const page = await unwrapOutcome(commands.works.run({ lang: "zh-Hans", sort: "latest" }));
  expect(page.items.map((w) => w.kind)).toEqual(["video", "recap", "photo"]);
  expect(page.items.every((w) => w.eventId === event && w.eventTitle === "Meeting")).toBe(true);
  expect(page.items[0]).toMatchObject({ cover: { cid: "poster" }, video: { cid: "film", mime: "video/mp4", durationMs: 5300 } });
  expect(page.items[1]).toMatchObject({
    id: deck,
    blockId: recapBlockId(deck),
    at: now - 15,
    creator: [{ name: "Editor" }],
    editions: [{ lang: "en" }, { lang: "zh-Hans" }],
  });
  expect(page.items[2]?.creator).toBeUndefined();
  expect(read.mock.calls.some(([cid]) => ["film", "poster", "slides", "gallery"].includes(cid))).toBe(false);
  const { work: slide } = await unwrapOutcome(commands.work.run({ id: recapBlockId(deck), lang: "en-US" }));
  await unwrapOutcome(commands.star.run({ id: deck, on: true }));
  expect((await unwrapOutcome(commands.work.run({ id: deck, lang: "zh-Hans" }))).work.starred).toBe(true);
  expect((await unwrapOutcome(commands.works.run({ lang: "en" }))).items.filter((w) => w.starred).map((w) => w.id)).toEqual([deck]);
  expect(slide.creator).toEqual([{ name: "Speaker" }]);
  expect((await unwrapOutcome(commands.work.run({ id: deck }))).work.creator).toEqual([{ name: "Speaker" }]);
  expect(page.items[1]?.href).toMatch(/\?article=zh-Hans$/);
  const slug = slide.href.slice("/plaza/work/".length);
  expect((await unwrapOutcome(commands.work.run({ id: slug }))).work.id).toBe(deck);
  expect(editionOf(slide, "constructor")?.lang).toBe("en");
  expect(editionOf(slide, "zh")?.creator).toEqual([{ name: "Editor" }]);
  expect(works()?.[1]?.creator).toBeUndefined();
  const first = works()?.[0];
  device.seed(owner, {
    type: "arc/sharer",
    key: archiveCreatorKey(`${owner}~gallery`),
    to: city,
    body: { credits: { creator: [{ name: "Camera crew", roleName: "Photography" }] } },
  });
  await device.settle();
  expect(works()?.[0]).toBe(first);
  const found = await unwrapOutcome(commands.works.run({ q: "meeting camera", kind: "photo", eventId: event }));
  expect(found.items.map((w) => w.creator?.[0]?.name)).toEqual(["Camera crew"]);
  expect((await commands.work.run({ id: `${owner}~private` })).ok).toBe(false);
  expect((await commands.present.run({ id: event, on: false, hideSeries: true })).ok).toBe(true);
  await device.settle();
  expect(works()).toEqual([]);
  expect((await commands.work.run({ id: deck })).ok).toBe(false);
});

test.each([false, true])("slide illustrations stay inside the recap with Archive mounted = %s", async (shared) => {
  const { device, commands, works } = open(shared);
  const figure = "symposium-fig-03";
  const orphan = "demos-0123456789abcdef0123456789abcdef-img-1";
  for (const key of [figure, orphan, "gallery-img-1"]) {
    device.seed(owner, {
      type: "arc/file",
      key,
      to: city,
      at: now - 30,
      body: { kind: "image", title: key, file: { cid: key, type: "image/png", size: 80 } },
    });
  }
  device.seed(owner, photo("audience", now - 20));
  device.seed(owner, {
    type: "arc/article",
    key: "symposium:en",
    to: city,
    at: now - 10,
    body: {
      kind: "recap",
      work: "symposium",
      title: "Symposium",
      event,
      from: [`${owner}~${figure}`, `${owner}~audience`],
      slides: { cid: "slides", type: "application/pdf", size: 512 },
      pages: 8,
      lang: "en",
      file: "recap",
      size: 160,
    },
  });
  await device.settle();

  const page = await unwrapOutcome(commands.works.run({ sort: "latest" }));
  expect(page.items.map((w) => w.id)).toEqual(["work:symposium", `${owner}~audience`, `${owner}~gallery-img-1`]);
  for (const key of [figure, orphan]) expect((await commands.work.run({ id: `${owner}~${key}` })).ok).toBe(false);
  const recap = works()?.find((w) => w.kind === "recap");
  expect(recap?.slides).toMatchObject({ cid: "slides", pages: 8 });
  expect(recap?.photos?.map((p) => p.cid).sort()).toEqual(["audience", figure]);
});

test.each([false, true])("generated figures do not inflate Plaza before the manuscript arrives, Archive mounted = %s", async (shared) => {
  const { device, commands } = open(shared);
  const cid = "bafkreiexampleqgm33jecak6i";
  const file = { cid, type: "image/png", size: 80 };
  device.seed(owner, photo("recap-session-fig-03", now - 17, { file }));
  device.seed(owner, photo("article-session-qgm33jecak6i-img-1", now - 18, { file }));
  device.seed(owner, photo("gallery-img-1", now - 19, { file }));
  await device.settle();

  const snap = device.model<PlazaModel>("plaza").sources.plaza.getSnapshot();
  expect(snap.city?.worksTotal).toBe(1);
  expect(snap.events[0]?.photos.map((p) => p.id)).toEqual([`${owner}~gallery-img-1`]);
  const results = await unwrapOutcome(commands.works.run({ kind: "photo", q: "session" }));
  expect(results.items).toHaveLength(0);
});

test("cursor advances by stable identity across insertions with no event photo cap", async () => {
  const { device, commands } = open(false);
  for (let i = 0; i < 90; i++) device.seed(owner, photo(`photo-${String(i).padStart(2, "0")}`, now - 5));
  const page = await unwrapOutcome(commands.works.run({ limit: 100, sort: "latest" }));
  expect(page.items.length).toBe(50);
  expect(page.nextCursor).toBe(`${owner}~photo-49`);
  device.seed(owner, photo("fresh", now - 1));
  await device.settle();
  const tail = await unwrapOutcome(commands.works.run({ cursor: page.nextCursor ?? "", limit: 50, sort: "latest" }));
  expect(tail.items.length).toBe(40);
  expect(tail.nextCursor).toBeNull();
  expect(new Set([...page.items, ...tail.items].map((w) => w.id)).size).toBe(90);
  expect(await commands.works.run({ cursor: "missing" })).toMatchObject({ ok: false, error: { code: "conflict", field: "cursor" } });
  expect((await unwrapOutcome(commands.works.run({ sort: "oldest", limit: 1 }))).items[0]?.id).toBe(`${owner}~photo-89`);
});

test.each([false, true])("an event restricted by link cannot appear via an unlinked work, Archive mounted = %s", async (shared) => {
  const { device, commands } = open(shared);
  device.seed(host, {
    type: "ev/event",
    key: "secret",
    to: city,
    at: now - 90,
    body: { title: "Restricted", start: now - 80, end: now - 70, place: "Hall", about: "", scope: "link" },
  });
  device.seed(owner, photo("unlisted", now - 3, { event: `${host}~secret` }));
  await device.settle();
  expect((await unwrapOutcome(commands.works.run({}))).items).toEqual([]);
});

test.each([false, true])(
  "a legacy city language pair keeps its raw key without reading both files in Plaza, Archive mounted = %s",
  async (shared) => {
    const { device, commands } = open(shared);
    device.seed(owner, {
      type: "arc/deck",
      key: "notes",
      to: city,
      at: now - 30,
      body: { title: "Notes", pages: 2, files: [{ cid: "slides", type: "application/pdf", size: 32 }] },
    });
    const prefix = recapBlockId(deck).slice(0, 32);
    for (const lang of ["", "zh-Hans"]) {
      device.seed(city, {
        type: "arc/article",
        key: `${prefix}-${lang || "orig"}`,
        to: city,
        at: now - 20,
        body: { deck, lang, file: `body-${lang}`, size: 32 },
      });
    }
    const { work } = await unwrapOutcome(commands.work.run({ id: deck }));
    expect(editionOf(work, "en")).toMatchObject({ key: "", lang: "en" });
    expect(editionOf(work, "zh-Hans")).toMatchObject({ key: "zh-Hans", lang: "zh-Hans" });
    expect(work.eventId).toBeUndefined();
  },
);

test("CLI shares the wall's recommendations and orders selected events by publication", async () => {
  const { device, commands } = open(false);
  device.seed(host, {
    type: "ev/event",
    key: "second",
    to: city,
    at: now - 80,
    body: { title: "Second", start: now - 70, end: now - 60, place: "Hall", about: "" },
  });
  for (let n = 0; n < 8; n++) device.seed(owner, photo(`series-${n}`, now - 5 - n));
  device.seed(owner, photo("earlier", now - 15, { event: `${host}~second` }));
  await device.settle();
  const snap = device.model<PlazaModel>("plaza").sources.plaza.getSnapshot();
  const expected = [...recommend(snap.works ?? [], snap.events)].map((w) => w.id);
  const page = await unwrapOutcome(commands.works.run({}));
  expect(page.items.map((w) => w.id)).toEqual(expected);
  const single = await unwrapOutcome(commands.works.run({ eventId: event, sort: "recommended" }));
  expect(single.items.map((w) => w.id)).toEqual(snap.works?.filter((w) => w.eventId === event).map((w) => w.id));
});

test.each([false, true])(
  "only public standalone and topic photos survive unresolved or cancelled events, Archive mounted = %s",
  async (shared) => {
    const { device, commands } = open(shared);
    device.seed(host, {
      type: "ev/event",
      key: "cancelled",
      to: city,
      at: now - 80,
      body: { title: "Cancelled", start: now - 70, end: now - 60, place: "Hall", about: "", state: "cancelled" },
    });
    device.seed(owner, photo("unresolved", now - 7, { event: `${host}~unknown` }));
    device.seed(owner, photo("cancelled", now - 6, { event: `${host}~cancelled` }));
    device.seed(owner, { type: "arc/channel", key: "album", to: city, at: now - 40, body: { title: "Album", about: "", status: "open" } });
    const shot = photo("public", now - 5);
    const { event: _, ...body } = shot.body;
    device.seed(owner, { ...shot, body });
    device.seed(owner, {
      type: "arc/connect",
      key: "album-photo",
      to: city,
      at: now - 4,
      body: { chan: `${owner}~album`, to: `${owner}~public` },
    });
    await device.settle();
    const page = await unwrapOutcome(commands.works.run({}));
    expect(page.items.map((w) => w.title)).toEqual(["public"]);
    expect(page.items[0]?.eventId).toBeUndefined();
  },
);

test.each([false, true])("a coordinator can star a single visible work offline and undo it with Archive mounted = %s", async (shared) => {
  const { device, commands, works } = open(shared);
  const id = `${owner}~gallery`;
  device.seed(owner, photo("gallery", now - 20));
  device.seed(owner, photo("other", now - 10));
  device.seed(owner, photo("private", now - 15, { private: true }));
  expect(await commands.star.run({ id: `${owner}~private`, on: true })).toMatchObject({ ok: false, error: { code: "not_found" } });
  expect(await commands.star.run({ id, on: true })).toEqual({ ok: true, data: { id, starred: true } });
  await device.settle();
  expect(
    works()
      ?.filter((w) => w.starred)
      .map((w) => w.id),
  ).toEqual([id]);
  await unwrapOutcome(commands.star.run({ id, on: true }));
  expect(device.records("plaza/show").map((r) => [r.header.key, r.pending])).toEqual([[`work~${recapBlockId(id)}`, true]]);
  expect(await commands.star.run({ id, on: false })).toEqual({ ok: true, data: { id, starred: false } });
  await device.settle();
  expect(works()?.some((w) => w.starred)).toBe(false);
});

test("curators and residents cannot boost works through commands or replicated records", async () => {
  const { device, commands, works } = open(false);
  const id = `${owner}~gallery`;
  device.seed(owner, photo("gallery", now - 20));
  device.as(owner, ["curator"], true);
  device.seed(owner, { type: "plaza/show", to: city, key: `work~${recapBlockId(id)}`, body: { on: true } });
  await device.settle();
  expect(works()?.map((w) => [w.id, !!w.starred])).toEqual([[id, false]]);
  for (const on of [true, false]) {
    expect(await commands.star.run({ id, on })).toMatchObject({ ok: false, error: { code: "forbidden" } });
  }
  device.as(owner, [], true);
  await device.settle();
  expect(await commands.star.run({ id, on: true })).toMatchObject({ ok: false, error: { code: "forbidden" } });
  expect(device.records("plaza/show")).toHaveLength(1);
});

test("guests see only the latest star signed during a coordinator term", async () => {
  const { device, works } = open(false);
  const id = `${owner}~gallery`;
  device.seed(owner, photo("gallery", now - 1000));
  const mark = (by: string, at: number, on: boolean) =>
    device.seed(by, { type: "plaza/show", key: `work~${recapBlockId(id)}`, to: city, at, body: { on } });
  device.terms([
    { who: host, role: "coordinator", from: now - 500, until: now - 50 },
    { who: owner, role: "coordinator", from: now - 100 },
  ]);
  device.as("", [], false);
  mark(host, now - 300, true);
  mark(owner, now - 200, false);
  await device.settle();
  expect(works()?.[0]?.starred).toBe(true);
  mark(owner, now - 20, false);
  await device.settle();
  expect(works()?.[0]?.starred).not.toBe(true);
});

test("a hidden work ID cannot select a visible work with a matching short code", async () => {
  const { device, commands } = open(false);
  device.seed(owner, photo("sample", now - 30));
  device.seed(owner, photo("hidden-sample", now - 20, { private: true }));
  const result = await commands.star.run({ id: `${owner}~hidden-sample`, on: true });
  expect(result).toMatchObject({ ok: false, error: { code: "not_found" } });
  expect(device.records("plaza/show")).toHaveLength(0);
});

test.each([false, true])(
  "materials reconnected after their original event became a Season appear in works and show, Archive mounted = %s",
  async (shared) => {
    const bystander = "did:zu:bystander";
    const { device, commands } = open(shared, [bystander]);
    const seasonRef = `${host}~ethcm`;
    const ceremonyRef = `${host}~ceremony`;
    const deckRef = `${owner}~season-deck`;
    device.seed(host, {
      type: "ev/event",
      key: "ethcm",
      to: city,
      at: now - 200,
      body: { title: "ETHChiangMai", start: now - 180, end: now - 120, place: "Hall", about: "" },
    });
    device.seed(owner, photo("season-shot", now - 150, { event: seasonRef }));
    device.seed(owner, {
      type: "arc/deck",
      key: "season-deck",
      to: city,
      at: now - 140,
      body: {
        event: seasonRef,
        title: "Opening Slides",
        pages: 2,
        files: [{ cid: "season-slides", type: "application/pdf", size: 32 }],
      },
    });
    device.seed(owner, {
      type: "arc/article",
      key: "season-article",
      to: city,
      at: now - 130,
      body: { deck: deckRef, lang: "en", file: "season-article-file", size: 42 },
    });
    device.seed(host, {
      type: "ev/edit",
      key: seasonRef,
      to: city,
      at: now - 100,
      body: { title: "ETHChiangMai", start: now - 180, end: now - 120, place: "", about: "", kind: "season" },
    });
    device.seed(host, {
      type: "ev/event",
      key: "ceremony",
      to: city,
      at: now - 90,
      body: { title: "Opening Ceremony", start: now - 85, end: now - 75, place: "Main Hall", about: "" },
    });
    device.seed(host, {
      type: "arc/connect",
      key: "reconnect-photo",
      to: city,
      at: now - 50,
      body: { chan: ceremonyRef, to: `${owner}~season-shot` },
    });
    device.seed(host, {
      type: "arc/connect",
      key: "reconnect-deck",
      to: city,
      at: now - 49,
      body: { chan: ceremonyRef, to: deckRef },
    });
    device.seed(host, {
      type: "ev/event",
      key: "secret",
      to: city,
      at: now - 95,
      body: { title: "Secret", start: now - 80, end: now - 70, place: "Room", about: "", scope: "link" },
    });
    device.seed(owner, photo("unknown-shot", now - 60, { event: `${host}~unknown` }));
    device.seed(owner, photo("secret-shot", now - 59, { event: `${host}~secret` }));
    device.seed(owner, {
      type: "arc/item",
      key: "opening-note",
      to: city,
      at: now - 45,
      body: { kind: "text", title: "Opening notes", text: "Notes", event },
    });
    device.seed(bystander, {
      type: "arc/connect",
      key: "leak-unknown",
      to: city,
      at: now - 40,
      body: { chan: event, to: `${owner}~unknown-shot` },
    });
    device.seed(bystander, {
      type: "arc/connect",
      key: "leak-secret",
      to: city,
      at: now - 39,
      body: { chan: event, to: `${owner}~secret-shot` },
    });
    await device.settle();

    const page = await unwrapOutcome(commands.works.run({ lang: "en", sort: "latest" }));
    expect(page.items.map((w) => [w.id, w.kind, w.eventId])).toEqual([
      [deckRef, "recap", ceremonyRef],
      [`${owner}~season-shot`, "photo", ceremonyRef],
    ]);
    const shownCeremony = await unwrapOutcome(commands.show.run({ id: ceremonyRef }));
    expect(shownCeremony.event?.realPhotos).toBe(1);
    const shownOpening = await unwrapOutcome(commands.show.run({ id: event }));
    expect(shownOpening.event?.realPhotos).toBe(0);
  },
);

test.each([false, true])(
  "uncredited manuscripts inherit deck credits while explicitly cleared manuscripts stay blank, Archive mounted = %s",
  async (shared) => {
    const { device, commands } = open(shared);
    device.seed(owner, {
      type: "arc/deck",
      key: "notes",
      to: city,
      at: now - 30,
      body: {
        event,
        title: "Slides",
        pages: 2,
        files: [{ cid: "slides", type: "application/pdf", size: 32 }],
        creator: [{ name: "Slides author", roleName: "Speaker" }],
      },
    });
    device.seed(owner, {
      type: "arc/article",
      key: "english",
      to: city,
      at: now - 15,
      body: { deck, lang: "en", file: "english-body", size: 25 },
    });
    device.seed(owner, {
      type: "arc/article",
      key: "chinese",
      to: city,
      at: now - 10,
      body: { deck, lang: "zh-Hans", file: "chinese-body", size: 25, creator: [{ name: "Writer" }] },
    });
    await device.settle();

    expect((await unwrapOutcome(commands.work.run({ id: deck, lang: "en" }))).work.creator).toEqual([
      { name: "Slides author", roleName: "Speaker" },
    ]);
    expect((await unwrapOutcome(commands.work.run({ id: deck, lang: "zh-Hans" }))).work.creator).toEqual([{ name: "Writer" }]);
    const found = await unwrapOutcome(commands.works.run({ q: "slides author", kind: "recap", lang: "en" }));
    expect(found.items.map((w) => w.id)).toEqual([deck]);

    device.seed(owner, {
      type: "arc/sharer",
      key: archiveCreatorKey(deck),
      to: city,
      at: now - 5,
      body: { credits: { creator: [{ name: "Updated speaker" }] } },
    });
    await device.settle();
    expect((await unwrapOutcome(commands.work.run({ id: deck, lang: "en" }))).work.creator).toEqual([
      { name: "Updated speaker", roleName: "Speaker" },
    ]);
    expect((await unwrapOutcome(commands.work.run({ id: deck, lang: "zh-Hans" }))).work.creator).toEqual([{ name: "Writer" }]);

    device.seed(owner, {
      type: "arc/sharer",
      key: archiveCreatorKey(`${owner}~english`, true),
      to: city,
      at: now - 1,
      body: { credits: {} },
    });
    await device.settle();
    const cleared = (await unwrapOutcome(commands.work.run({ id: deck, lang: "en" }))).work;
    expect(cleared.creator).toBeUndefined();
    expect(cleared.creditText).toBeUndefined();
  },
);

test.each([false, true])(
  "Plaza surfaces and distinguishes Recaps and authored Articles while excluding Replay decks, Archive mounted = %s",
  async (shared) => {
    const speaker = "did:web:speaker.example";
    const editor = "did:web:editor.example";
    const author = "did:web:author.example";
    const { device, commands } = open(shared, [speaker, editor, author]);
    const model = device.model<PlazaModel>("plaza");
    const audioTalkEvent = `${host}~audio-roundtable`;

    device.seed(host, {
      type: "ev/event",
      key: "audio-roundtable",
      to: city,
      at: now - 100,
      body: {
        title: "Sleep Roundtable",
        start: now - 90,
        end: now - 70,
        place: "Garden",
        about: "",
        agenda: [{ at: now - 90, title: "Talk", who: "Dr. Sid", by: speaker }],
      },
    });

    device.seed(owner, {
      type: "arc/deck",
      key: "replay-only",
      to: city,
      at: now - 60,
      body: {
        event,
        title: "Replay Only Deck",
        pages: 6,
        files: [{ cid: "replay-only-pdf", type: "application/pdf", size: 64 }],
        creator: [{ did: speaker, name: "Dr. Sid", roleName: "Speaker" }],
      },
    });

    const legacyDeckRef = `${owner}~legacy-deck`;
    device.seed(owner, {
      type: "arc/deck",
      key: "legacy-deck",
      to: city,
      at: now - 50,
      body: {
        event,
        title: "Legacy Talk Slides",
        pages: 4,
        files: [{ cid: "legacy-slides-pdf", type: "application/pdf", size: 48 }],
        creator: [{ did: speaker, name: "Dr. Sid" }],
      },
    });
    device.seed(owner, {
      type: "arc/article",
      key: "legacy-recap-en",
      to: city,
      at: now - 45,
      body: {
        deck: legacyDeckRef,
        lang: "en",
        file: "legacy-recap-en-cid",
        size: 120,
        creator: [{ did: editor, name: "Editorial Desk", roleName: "Compiler" }],
      },
    });

    const roomPhotoRef = `${owner}~room-shot`;
    device.seed(owner, {
      type: "arc/file",
      key: "room-shot",
      to: city,
      at: now - 40,
      body: {
        kind: "image",
        title: "Room Shot",
        event: audioTalkEvent,
        file: { cid: "room-shot-cid", type: "image/jpeg", size: 96 },
        w: 1600,
        h: 1066,
      },
    });

    const slideLessBody = JSON.stringify({
      lang: "en",
      title: "Why Cool Rooms Deepen Slow-Wave Sleep",
      lead: "Thermal gradient mechanisms from the audio session.",
      sections: [
        {
          t: 0,
          slide: 0,
          title: "Core Heat Loss",
          paragraphs: [
            { t: 5, text: "Distal vasodilation sheds core heat before sleep onset." },
            { t: 10, kind: "figure", photo: recapBlockId(roomPhotoRef), text: "" },
          ],
        },
      ],
    });
    const slideLessBytes = new TextEncoder().encode(slideLessBody);
    const storedRecapCid = "sleep-recap-en-cid";
    device.files.set(storedRecapCid, { bytes: slideLessBytes, type: "application/json", state: "sent" });

    device.seed(editor, {
      type: "arc/article",
      key: "sleep-recap:en",
      to: city,
      at: now - 35,
      body: {
        kind: "recap",
        work: "sleep-roundtable-recap",
        title: "Why Cool Rooms Deepen Slow-Wave Sleep",
        event: audioTalkEvent,
        from: [roomPhotoRef],
        cover: { cid: "room-shot-cid", type: "image/jpeg", size: 96, w: 1600, h: 1066 },
        lang: "en",
        file: storedRecapCid,
        size: slideLessBytes.length,
        creator: [
          { did: speaker, name: "Dr. Sid", roleName: "Speaker" },
          { did: editor, name: "Editorial Desk", roleName: "Compiler" },
        ],
      },
    });
    device.seed(editor, {
      type: "arc/article",
      key: "sleep-recap:zh-Hans",
      to: city,
      at: now - 34,
      body: {
        kind: "recap",
        work: "sleep-roundtable-recap",
        event: audioTalkEvent,
        from: [roomPhotoRef],
        lang: "zh-Hans",
        file: "sleep-recap-zh-cid",
        size: 220,
        creator: [
          { did: speaker, name: "Dr. Sid", roleName: "Speaker" },
          { did: editor, name: "Editorial Desk", roleName: "Compiler" },
        ],
      },
    });

    const untitledEssayBody = JSON.stringify({
      sections: [
        {
          t: 0,
          slide: 0,
          paragraphs: [{ t: 0, text: "A standalone essay blob without duplicated title or section heading." }],
        },
      ],
    });
    const untitledEssayBytes = new TextEncoder().encode(untitledEssayBody);
    device.files.set("essay-cid", { bytes: untitledEssayBytes, type: "application/json", state: "sent" });

    device.seed(author, {
      type: "arc/article",
      key: "independent-essay",
      to: city,
      at: now - 20,
      body: {
        kind: "article",
        title: "Civic Epistemology in Shared Cities",
        lang: "en",
        file: "essay-cid",
        size: untitledEssayBytes.length,
        creator: [{ did: author, name: "Ada", roleName: "Author" }],
      },
    });
    device.seed(author, {
      type: "arc/article",
      key: "event-linked-original",
      to: city,
      at: now - 19,
      body: {
        kind: "article",
        title: "Personal Reflection After the Roundtable",
        event: audioTalkEvent,
        lang: "en",
        file: "reflection-cid",
        size: 180,
        creator: [{ did: author, name: "Ada", roleName: "Author" }],
      },
    });

    await device.settle();

    const recaps = await unwrapOutcome(commands.works.run({ kind: "recap", lang: "en", sort: "latest" }));
    const articles = await unwrapOutcome(commands.works.run({ kind: "article", lang: "en", sort: "latest" }));
    expect(recaps.items.map((w) => [w.id, w.kind])).toEqual([
      ["work:sleep-roundtable-recap", "recap"],
      [legacyDeckRef, "recap"],
    ]);
    expect(articles.items.map((w) => [w.title, w.kind])).toEqual([
      ["Personal Reflection After the Roundtable", "article"],
      ["Civic Epistemology in Shared Cities", "article"],
    ]);
    expect(recaps.items.some((w) => w.title.includes("Replay Only"))).toBe(false);
    expect(articles.items.some((w) => w.title.includes("Replay Only"))).toBe(false);

    const legacySplit = recaps.items.find((w) => w.id === legacyDeckRef);
    expect(legacySplit).toMatchObject({
      id: legacyDeckRef,
      blockId: recapBlockId(legacyDeckRef),
      kind: "recap",
      eventId: event,
      creator: [
        { did: speaker, name: "Dr. Sid", roleName: "Speaker" },
        { did: editor, name: "Editorial Desk", roleName: "Editor" },
      ],
    });

    const slideLess = recaps.items.find((w) => w.id === "work:sleep-roundtable-recap");
    expect(slideLess).toMatchObject({
      id: "work:sleep-roundtable-recap",
      blockId: recapBlockId("work:sleep-roundtable-recap"),
      kind: "recap",
      eventId: audioTalkEvent,
      cover: { cid: "room-shot-cid", mime: "image/jpeg", w: 1600, h: 1066 },
      editions: [{ lang: "en" }, { lang: "zh-Hans" }],
    });

    const essaySlug = articles.items[1]?.href.slice("/plaza/work/".length) ?? "";
    expect((await unwrapOutcome(commands.work.run({ id: essaySlug }))).work.kind).toBe("article");

    const snapWork = model.sources.plaza.getSnapshot().works?.find((w) => w.id === "work:sleep-roundtable-recap");
    expect(snapWork?.slides).toBeUndefined();
    expect(snapWork?.photos).toEqual([{ id: recapBlockId(roomPhotoRef), cid: "room-shot-cid", mime: "image/jpeg", w: 1600, h: 1066 }]);

    const parsedManuscript = await model.readArticle?.(storedRecapCid);
    expect(parsedManuscript).toMatchObject({
      title: "Why Cool Rooms Deepen Slow-Wave Sleep",
      lead: "Thermal gradient mechanisms from the audio session.",
      sections: [
        {
          title: "Core Heat Loss",
          paragraphs: [
            { text: "Distal vasodilation sheds core heat before sleep onset." },
            { kind: "figure", photo: recapBlockId(roomPhotoRef), text: "" },
          ],
        },
      ],
    });

    const parsedUntitled = await model.readArticle?.("essay-cid");
    expect(parsedUntitled).toMatchObject({
      sections: [{ paragraphs: [{ text: "A standalone essay blob without duplicated title or section heading." }] }],
    });
    const previewUntitled = await model.readArticlePreview?.("essay-cid");
    expect(previewUntitled).toMatchObject({
      excerpt: "A standalone essay blob without duplicated title or section heading.",
      sections: 1,
    });

    expect(materialWorks([], new Map(), city)).toEqual([]);
  },
);

test.each([false, true])(
  "Plaza excludes dead orphan deck: recaps and preserves edition CIDs and hydrated manuscript titles when Archive mounted = %s",
  async (shared) => {
    const { device, commands } = open(shared);
    const enc = new TextEncoder();
    const enCid = "gene-recap-en-cid";
    const enBytes = enc.encode(
      JSON.stringify({
        lang: "en",
        title: "What Happens After a Gene Therapy Injection?",
        lead: "From cell basics to plasmid DNA and mRNA.",
        sections: [{ title: "Delivery", t: 0, slide: 1, paragraphs: [{ t: 0, text: "Vectors enter target cells." }] }],
      }),
    );
    const zhCid = "gene-recap-zh-cid";
    const zhBytes = enc.encode(
      JSON.stringify({
        lang: "zh-Hans",
        title: "基因治疗实战指南：从细胞基础到质粒 DNA 与 mRNA",
        lead: "从细胞基础出发，拆解质粒 DNA 与 mRNA。",
        sections: [{ title: "递送机制", t: 0, slide: 1, paragraphs: [{ t: 0, text: "载体进入靶细胞。" }] }],
      }),
    );
    device.files.set(enCid, { bytes: enBytes, type: "application/json", state: "sent" });
    device.files.set(zhCid, { bytes: zhBytes, type: "application/json", state: "sent" });

    const liveDeckRef = `${owner}~gene-deck`;
    const droppedDeckRef = `${owner}~dropped-deck`;
    for (const [key, title] of [
      ["gene-deck", "Gene_Therapy_Field_Guide_AV"],
      ["dropped-deck", "Dropped_Deck_Slides"],
    ] as const) {
      device.seed(owner, {
        type: "arc/deck",
        key,
        to: city,
        at: now - 50,
        body: { event, title, pages: 10, files: [{ cid: `slides-${key}`, type: "application/pdf", size: 64 }] },
      });
    }
    device.seed(owner, { type: "arc/mark", key: droppedDeckRef, to: city, at: now - 40, body: { to: "drop" } });

    device.seed(owner, {
      type: "arc/article",
      key: "gene-en",
      to: city,
      at: now - 45,
      body: { deck: liveDeckRef, lang: "en", file: enCid, size: enBytes.byteLength },
    });
    device.seed(owner, {
      type: "arc/article",
      key: "gene-zh",
      to: city,
      at: now - 44,
      body: { deck: liveDeckRef, lang: "zh-Hans", file: zhCid, size: zhBytes.byteLength },
    });
    device.seed(owner, {
      type: "arc/article",
      key: "orphan-missing",
      to: city,
      at: now - 43,
      body: { deck: `${owner}~tombstoned-deck`, lang: "en", file: enCid, size: enBytes.byteLength },
    });
    device.seed(owner, {
      type: "arc/article",
      key: "orphan-dropped",
      to: city,
      at: now - 42,
      body: { deck: droppedDeckRef, lang: "en", file: enCid, size: enBytes.byteLength },
    });
    await device.settle();

    const model = device.model<PlazaModel>("plaza");
    const listed = await unwrapOutcome(commands.works.run({ kind: "recap" }));
    expect(listed.items.map((w) => w.id)).toEqual([liveDeckRef]);

    const { work } = await unwrapOutcome(commands.work.run({ id: liveDeckRef }));
    const enEd = editionOf(work, "en");
    const zhEd = editionOf(work, "zh-Hans");
    expect(enEd?.cid).toBe(enCid);
    expect(zhEd?.cid).toBe(zhCid);

    const enPreview = await model.readArticlePreview?.(enEd?.cid ?? "");
    const zhPreview = await model.readArticlePreview?.(zhEd?.cid ?? "");
    expect(enPreview?.title).toBe("What Happens After a Gene Therapy Injection?");
    expect(zhPreview?.title).toBe("基因治疗实战指南：从细胞基础到质粒 DNA 与 mRNA");
    if (shared) {
      await vi.waitFor(() => {
        const snap = model.sources.plaza.getSnapshot().works?.find((w) => w.id === liveDeckRef);
        expect(editionOf(snap ?? work, "en")?.title).toBe("What Happens After a Gene Therapy Injection?");
        expect(editionOf(snap ?? work, "zh-Hans")?.title).toBe("基因治疗实战指南：从细胞基础到质粒 DNA 与 mRNA");
      });
    }
  },
);

test("Recap preview and full manuscript expose the subtitle without replacing the lead", () => {
  const intro = { title: "A new result", subtitle: "A small sample", lead: "Read the measurements in context." };
  const data = new TextEncoder().encode(
    JSON.stringify({ ...intro, lang: "en", sections: [{ title: "Evidence", paragraphs: [{ text: "Findings." }] }] }),
  );
  expect(parseArticleManuscript(data)).toMatchObject(intro);
  expect(parseArticlePreview(data)).toMatchObject({ title: intro.title, subtitle: intro.subtitle, excerpt: intro.lead });
});

test.each([false, true])(
  "G3 Plaza resolves flat primaryPath to /@<handle>/<slug> (appending -2 on reserved slug collision) and falls back to /archive/b/<slug> on co-authored, closed, hidden, or revoked sites (Archive mounted = %s)",
  async (shared) => {
    const lin = "did:web:lin.example";
    const mei = "did:web:mei.example";
    const visitor = "did:web:guestwriter.example";
    const { device, works } = open(shared, [lin, mei, visitor]);
    const enc = new TextEncoder();
    const putBlob = (cid: string, title: string) => {
      const bytes = enc.encode(
        JSON.stringify({ lang: "en", title, sections: [{ t: 0, slide: 0, paragraphs: [{ t: 0, text: `${title} body.` }] }] }),
      );
      device.files.set(cid, { bytes, type: "application/json", state: "sent" });
      return bytes.byteLength;
    };

    device.seed(lin, { type: "garden/name", key: "lin", to: city, at: now - 80, body: {} });
    device.seed(lin, {
      type: "site/index",
      key: "site",
      to: city,
      at: now - 79,
      body: { kind: "static", files: { "/index.html": { hash: "h1", mime: "text/html", size: 12 } } },
    });
    device.seed(mei, { type: "garden/name", key: "mei", to: city, at: now - 78, body: {} });
    device.seed(mei, {
      type: "site/index",
      key: "site",
      to: city,
      at: now - 77,
      body: {
        kind: "static",
        files: {
          "/index.html": { hash: "h2", mime: "text/html", size: 12 },
          "/mei-static-conflict-essay/index.html": { hash: "h3", mime: "text/html", size: 12 },
        },
      },
    });
    device.seed(visitor, { type: "garden/name", key: "guestwriter", to: city, at: now - 76, body: {} });
    device.seed(visitor, {
      type: "site/index",
      key: "site",
      to: city,
      at: now - 75,
      body: { kind: "garden", root: "home", pages: ["home"] },
    });

    const soloSize = putBlob("solo-cid", "River Field Notes");
    device.seed(lin, {
      type: "arc/article",
      key: "river-notes:en",
      to: city,
      at: now - 30,
      body: {
        kind: "article",
        work: "river-notes",
        title: "River Field Notes",
        lang: "en",
        file: "solo-cid",
        size: soloSize,
        creator: [{ did: lin, name: "Lin", roleName: "Author" }],
      },
    });

    const jointSize = putBlob("joint-cid", "Shared Basin Study");
    device.seed(lin, {
      type: "arc/article",
      key: "basin-study:en",
      to: city,
      at: now - 25,
      body: {
        kind: "article",
        work: "basin-study",
        title: "Shared Basin Study",
        lang: "en",
        file: "joint-cid",
        size: jointSize,
        creator: [
          { did: lin, name: "Lin", roleName: "Author" },
          { did: mei, name: "Mei", roleName: "Author" },
        ],
      },
    });

    const conflictSize = putBlob("conflict-cid", "Mei Static Conflict Essay");
    device.seed(mei, {
      type: "arc/article",
      key: "mei-essay:en",
      to: city,
      at: now - 20,
      body: {
        kind: "article",
        work: "mei-essay",
        title: "Mei Static Conflict Essay",
        lang: "en",
        file: "conflict-cid",
        size: conflictSize,
        creator: [{ did: mei, name: "Mei", roleName: "Author" }],
      },
    });

    device.seed(host, {
      type: "arc/intake",
      key: visitor,
      to: city,
      at: now - 70,
      body: { on: true },
    });
    const visitorSize = putBlob("visitor-cid", "Guest Dispatch");
    device.seed(visitor, {
      type: "arc/article",
      key: "guest-dispatch:en",
      to: city,
      at: now - 15,
      body: {
        kind: "article",
        work: "guest-dispatch",
        title: "Guest Dispatch",
        lang: "en",
        file: "visitor-cid",
        size: visitorSize,
        creator: [{ did: visitor, name: "Guest", roleName: "Author" }],
      },
    });
    device.seed(host, {
      type: "arc/mark",
      key: `${visitor}~guest-dispatch:en`,
      to: city,
      at: now - 14,
      body: { to: "open" },
    });

    await device.settle();

    const snap1 = works() ?? [];
    const solo = snap1.find((w) => w.title === "River Field Notes");
    const joint = snap1.find((w) => w.title === "Shared Basin Study");
    const conflict = snap1.find((w) => w.title === "Mei Static Conflict Essay");
    const guest = snap1.find((w) => w.title === "Guest Dispatch");
    expect(solo?.primaryPath).toBe("/@lin/river-field-notes");
    expect(solo?.creatorHandles).toEqual({ [lin]: "lin" });
    expect(joint?.primaryPath).toMatch(/^\/archive\/b\/shared-basin-study-/);
    expect(joint?.creatorHandles).toEqual({ [lin]: "lin", [mei]: "mei" });
    expect(conflict?.primaryPath).toBe("/@mei/mei-static-conflict-essay-2");
    expect(guest?.primaryPath).toBe("/@guestwriter/guest-dispatch");

    device.seed(host, { type: "garden/revoke", key: visitor, to: city, at: now - 6, body: {} });
    device.seed(lin, { type: "site/index", key: "site", to: city, at: now - 5, body: { kind: "static", off: true } });
    await device.settle();
    const snap2 = works() ?? [];
    const soloAfterOff = snap2.find((w) => w.title === "River Field Notes");
    const guestAfterRevoke = snap2.find((w) => w.title === "Guest Dispatch");
    expect(soloAfterOff?.primaryPath).toMatch(/^\/archive\/b\/river-field-notes-/);
    expect(guestAfterRevoke?.primaryPath).toMatch(/^\/archive\/b\/guest-dispatch-/);
  },
);
