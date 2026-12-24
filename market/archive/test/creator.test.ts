import { archiveCreatorKey, archiveMaterialsUnit, checkUnit, seatDid, seatInviteKey, seatLock } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { claimCode, INVITE_TYPE, sha256 } from "@pol/zu";
import { expect, test } from "vitest";
import { articleBytes } from "../src/article.ts";
import { personBlocks } from "../src/client/lib/shelf.ts";
import { idOf } from "../src/fold.ts";
import * as archive from "../src/index.ts";
import type { ArchiveModel } from "../src/model.ts";

const CITY = "did:web:community.example";
const DESK = "did:web:desk.example";
const COORD = "did:web:coordinator.example";
const WRITER = "did:web:writer.example";
const NOW = 1_000_000;

function setup() {
  const device = start(archive, { me: DESK, city: CITY, residents: [DESK, COORD, WRITER], now: NOW, offline: true });
  device.office("coordinator", [COORD]);
  device.seed(DESK, { type: "arc/channel", key: "notes", to: CITY, at: NOW - 200, body: { title: "Notes", about: "", status: "open" } });
  const model = device.model<ArchiveModel>("archive");
  const world = () => model.sources.archive.getSnapshot();
  const materials = async () =>
    checkUnit(archiveMaterialsUnit(CITY), await device.ctx.store.query({ to: CITY })).resolve(device.ctx.city.now()).archiveMaterials;
  return { device, model, world, materials };
}

test.each(["claim", "assign"])("a creator remains discoverable through either DID after seat/%s", async (method) => {
  const { device, model, world, materials } = setup();
  const secret = new Uint8Array(32).fill(17);
  device.seed(COORD, {
    type: INVITE_TYPE,
    key: seatInviteKey("writer"),
    to: CITY,
    at: NOW - 100,
    body: { hash: sha256(secret), seat: seatLock(secret), until: NOW + 100_000 },
  });
  const cid = String(device.records(INVITE_TYPE)[0]?.cid);
  const seat = seatDid(cid);
  const original = [{ did: seat, name: "Writer" }];
  device.seed(DESK, { type: "arc/item", key: "story", to: CITY, at: NOW - 90, body: { kind: "note", title: "Story", creator: original } });
  device.seed(DESK, {
    type: "arc/item",
    key: "old",
    to: CITY,
    at: NOW - 80,
    body: { kind: "note", title: "Upload", sharer: { by: seat } },
  });
  device.seed(DESK, { type: "arc/item", key: "plain", to: CITY, at: NOW - 75, body: { kind: "note", title: "Plain" } });
  device.seed(DESK, {
    type: "arc/item",
    key: "name",
    to: CITY,
    at: NOW - 70,
    body: { kind: "note", title: "Anonymous", creator: [{ name: "Writer" }] },
  });
  await device.settle();
  const titles = (did: string) => personBlocks(world(), did).map((b) => b.title);
  expect(titles(seat)).toEqual(["Story"]);
  expect(titles(WRITER)).toEqual([]);
  expect(titles(DESK)).toEqual([]);
  device.seed(method === "claim" ? WRITER : COORD, {
    type: `seat/${method}`,
    key: cid,
    to: CITY,
    at: NOW - 5,
    body: method === "claim" ? { code: claimCode(secret) } : { did: WRITER },
  });
  await device.settle();
  expect(device.ctx.city.now().seatDids?.[seat]).toBe(WRITER);
  for (const creator of [seat, WRITER]) {
    expect(titles(creator)).toEqual(["Story"]);
    const listed = await model.commands.list.run({ creator });
    expect(listed.ok && listed.data.blocks.map((b) => b.title)).toEqual(["Story"]);
    const index = await model.commands.index.run({ creator });
    expect(index.ok && index.data.items.map((b) => b.title)).toEqual(["Story"]);
  }
  const published = await materials();
  expect(published.find((b) => b.title === "Story")?.creator).toEqual(original);
  expect(published.find((b) => b.title === "Upload")?.creator).toBeUndefined();
  expect(world().blocks.get(idOf(`${DESK}~story`))?.creator).toEqual(original);
  device.dispose();
});

test("credits can be corrected or cleared without changing the uploader, legacy sharer or edit permissions", async () => {
  const { device, model, world, materials } = setup();
  const creator = [{ did: WRITER }, { name: "Camera team", type: "Organization" as const }];
  const added = await model.commands.addItem.run({
    channel: "Notes",
    kind: "text",
    title: "Essay",
    body: "Text",
    creator,
    creditText: "Uploaded by Desk.",
    sharer: { by: COORD },
  });
  expect(added.ok).toBe(true);
  if (!added.ok) return;
  const id = added.data.id;
  const block = () => world().blocks.get(id);
  expect(block()).toMatchObject({ creator, creditText: "Uploaded by Desk.", by: DESK, sharer: { by: COORD } });
  device.as(WRITER);
  await device.settle();
  expect(block()?.may.share).toBe(false);
  expect((await model.commands.setCredits.run({ id, creator: [{ did: WRITER }] })).ok).toBe(false);
  device.as(COORD, ["coordinator"]);
  const replacement = [{ name: "New studio" }];
  expect((await model.commands.setCredits.run({ id, creator: replacement })).ok).toBe(true);
  expect(block()?.creator).toEqual(replacement);
  expect(block()?.creditText).toBeUndefined();
  expect((await materials())[0]?.creator).toEqual(replacement);
  device.as(DESK);
  device.tick(10);
  expect((await model.commands.setCredits.run({ id, clear: true })).ok).toBe(true);
  expect(block()?.creator).toBeUndefined();
  expect(block()?.sharer).toEqual({ by: COORD });
  expect((await materials())[0]?.creator).toBeUndefined();
  device.dispose();
});

test("manuscripts have distinct source paths, credits and permissions per language", async () => {
  const { device, model, world, materials } = setup();
  const ref = `${DESK}~deck`;
  const id = idOf(ref);
  const slides = [{ name: "Slide designer" }];
  const writer = [{ did: WRITER, name: "Writer" }];
  const translator = [{ name: "Translator" }];
  const markdown = "# Talk\n\nA complete draft.\n\n## Opening #1\n\nThe body of the talk.";
  device.seed(DESK, {
    type: "arc/deck",
    key: "deck",
    to: CITY,
    at: NOW - 90,
    body: {
      title: "Talk",
      pages: 2,
      files: [{ cid: "bafy-deck", type: "application/pdf", size: 20 }],
      creator: slides,
    },
  });
  device.seed(DESK, { type: "arc/connect", key: "place", to: CITY, at: NOW - 80, body: { chan: `${DESK}~notes`, to: ref } });
  await device.settle();
  const block = () => world().blocks.get(id);
  const recapBlock = () => world().blocks.get(idOf(`deck:${ref}`));
  const publicDeck = async () => (await materials()).find((m) => m.ref === ref);
  expect(block()?.creator).toEqual(slides);
  expect((await model.commands.saveArticle.run({ id, lang: "", markdown, creator: writer })).ok).toBe(true);
  expect((await model.commands.saveArticle.run({ id, lang: "en", markdown, creator: translator, creditText: "Edited." })).ok).toBe(true);
  expect(recapBlock()?.articleCredits?.get("")?.creator).toEqual(writer);
  expect(recapBlock()?.articleCredits?.get("en")?.creator).toEqual(translator);
  const deck = await publicDeck();
  expect(deck?.origin).toEqual({ by: DESK, key: "deck", type: "arc/deck", blockRef: ref });
  expect(deck?.sourceEvent).toBeUndefined();
  expect(deck?.creator).toEqual(slides);
  const original = deck?.deck?.articles.find((a) => a.lang === "");
  const translated = deck?.deck?.articles.find((a) => a.lang === "en");
  expect(original).toMatchObject({ by: DESK, key: expect.any(String), creator: writer });
  expect(translated).toMatchObject({ by: DESK, key: expect.any(String), creator: translator, creditText: "Edited." });
  expect(original?.key).not.toBe(translated?.key);
  const sourceRef = `${translated?.by}~${translated?.key}`;
  const recap = await model.commands.addItem.run({ channel: "Notes", kind: "text", title: "Recap", body: "Review", from: [id, sourceRef] });
  expect(recap.ok).toBe(true);
  if (!recap.ok) return;
  const shown = await model.commands.show.run({ id: recap.data.id });
  expect(shown.ok && shown.data.block?.from).toEqual([ref, sourceRef]);
  expect((await materials()).find((m) => m.title === "Recap")?.from).toEqual([ref, sourceRef]);
  const matched = await model.commands.list.run({ articleCreator: WRITER });
  expect(matched.ok && matched.data.blocks.map((b) => b.ref)).toEqual([`deck:${ref}`]);
  const uncredited = await model.commands.list.run({ creator: WRITER });
  expect(uncredited.ok && uncredited.data.blocks).toEqual([]);
  device.as(WRITER);
  await device.settle();
  expect(block()?.may.flip).toBe(false);
  expect(recapBlock()?.may.creditArticle).toEqual([]);
  expect((await model.commands.setCredits.run({ id, articleLanguage: "", clear: true })).ok).toBe(false);
  device.seed(WRITER, {
    type: "arc/sharer",
    key: archiveCreatorKey(`${DESK}~${original?.key}`, true),
    to: CITY,
    at: NOW + 1,
    body: { credits: {} },
  });
  await device.settle();
  expect(recapBlock()?.articleCredits?.get("")?.creator).toEqual(writer);
  expect((await publicDeck())?.deck?.articles.find((a) => a.lang === "")?.creator).toEqual(writer);
  device.as(COORD, ["coordinator"]);
  device.tick(5);
  expect((await model.commands.setCredits.run({ id, articleLanguage: "fr", clear: true })).ok).toBe(false);
  expect((await model.commands.setCredits.run({ id, articleLanguage: "en", clear: true })).ok).toBe(true);
  expect(recapBlock()?.articleCredits?.get("en")?.creator).toBeUndefined();
  expect(recapBlock()?.articleCredits?.get("")?.creator).toEqual(writer);
  expect((await publicDeck())?.deck?.articles.find((a) => a.lang === "en")?.creditText).toBeUndefined();
  expect(block()?.creator).toEqual(slides);
  device.as(DESK);
  device.tick(5);
  expect((await model.commands.saveArticle.run({ id, lang: "en", markdown, creator: writer })).ok).toBe(true);
  expect(recapBlock()?.articleCredits?.get("en")?.creator).toEqual(writer);
  expect((await publicDeck())?.deck?.articles.find((a) => a.lang === "en")?.creator).toEqual(writer);
  device.dispose();
});

test("file credits, upstream works, and private uploads are independent", async () => {
  const { device, world, materials, model } = setup();
  const creator = [{ did: WRITER, name: "Writer" }];
  const fileRef = `${DESK}~slides`;
  const id = idOf(fileRef);
  device.seed(DESK, {
    type: "arc/file",
    key: "slides",
    to: CITY,
    at: NOW - 200,
    body: {
      title: "Slides",
      kind: "file",
      file: { cid: "bafy-slides", type: "application/pdf", size: 20 },
      creator,
    },
  });
  await device.settle();
  expect(world().blocks.get(id)?.creator).toEqual(creator);
  expect((await model.commands.addItem.run({ kind: "text", title: "Minutes", body: "Summary", channel: "Notes", from: [id] })).ok).toBe(
    true,
  );
  expect(
    (await model.commands.addItem.run({ kind: "text", title: "Draft", body: "Notes", channel: "Notes", private: true, creator })).ok,
  ).toBe(true);
  const pub = await materials();
  expect(pub.find((m) => m.title === "Slides")).toMatchObject({
    creator,
    origin: { by: DESK, key: "slides", type: "arc/file", blockRef: fileRef },
  });
  const minutes = pub.find((m) => m.title === "Minutes");
  expect(minutes?.from).toEqual([fileRef]);
  expect(minutes?.creator).toBeUndefined();
  expect(pub.find((m) => m.title === "Draft")).toBeUndefined();
  expect((await model.commands.setCredits.run({ id })).ok).toBe(false);
  expect((await model.commands.setCredits.run({ id, clear: true, creator })).ok).toBe(false);
  device.dispose();
});

test("city self-credits are stripped from standalone recaps and coordinator credit overrides", async () => {
  const device = start(archive, {
    me: COORD,
    city: CITY,
    label: "Zuzalu ChiangMai",
    residents: [DESK, COORD, WRITER],
    roles: ["coordinator"],
    now: NOW,
    offline: true,
  });
  device.office("coordinator", [COORD]);
  const workSlug = "red-light-dosing-boundaries";
  const workKey = `work:${workSlug}`;
  device.seed(CITY, {
    type: "arc/article",
    key: `${workSlug}:zh-Hans`,
    to: CITY,
    at: NOW - 50,
    body: {
      kind: "recap",
      work: workSlug,
      title: "红光剂量边界",
      lang: "zh-Hans",
      file: "bafy-recap",
      size: 42,
      creator: [
        { did: WRITER, name: "Tom Sanderson", type: "Person", roleName: "Speaker" },
        { name: "ZuChiangMai", type: "Organization", roleName: "Editor" },
        { did: CITY, roleName: "Editor" },
      ],
    },
  });
  device.seed(COORD, {
    type: "arc/sharer",
    key: archiveCreatorKey(workKey),
    to: CITY,
    at: NOW - 10,
    body: {
      credits: {
        creator: [
          { did: WRITER, name: "Tom Sanderson", type: "Person", roleName: "Speaker" },
          { name: "ZuChiangMai", type: "Organization", roleName: "Editor" },
        ],
      },
    },
  });
  await device.settle();
  const model = device.model<ArchiveModel>("archive");
  const recapBlock = model.sources.archive.getSnapshot().blocks.get(idOf(workKey));
  expect(recapBlock?.creator).toEqual([{ did: WRITER, name: "Tom Sanderson", type: "Person", roleName: "Speaker" }]);
  expect(recapBlock?.articleCredits?.get("zh-Hans")?.creator).toEqual([
    { did: WRITER, name: "Tom Sanderson", type: "Person", roleName: "Speaker" },
  ]);
  device.dispose();
});

const editor = [{ did: COORD, roleName: "Editor" }];
const drafting = {
  name: "Recap Agent",
  model: "example/writer-3.2",
  operator: { type: "Organization" as const, did: CITY },
  roleName: "Drafting",
  with: [COORD],
};

test("an offline correction keeps contributions separate, removes dangling links and accepts explicit withdrawals", async () => {
  const { device, model, world, materials } = setup();
  const item = { channel: "Notes", kind: "text" as const, title: "Recap", body: "A report" };
  const agent = [drafting];
  const creator = [{ did: WRITER }];
  expect((await model.commands.addItem.run({ ...item, creator, agent })).ok).toBe(false);
  const added = await model.commands.addItem.run({ ...item, creator, contributor: editor, agent });
  expect(added.ok).toBe(true);
  if (!added.ok) throw new Error("Missing item");
  const id = added.data.id;
  const block = () => world().blocks.get(id);
  const show = await model.commands.show.run({ id });
  expect(show.ok && show.data.block).toMatchObject({ creator, contributor: editor, agent });
  expect((await materials())[0]).toMatchObject({ creator, contributor: editor, agent });
  for (const did of [COORD, CITY]) {
    const found = await model.commands.list.run({ creator: did });
    expect(found.ok && found.data.blocks).toEqual([]);
  }
  const author = [{ name: "Writer" }];
  expect((await model.commands.setCredits.run({ id, creator: author })).ok).toBe(true);
  expect(block()).toMatchObject({ creator: author, contributor: editor, agent });
  device.tick(5);
  const revision = [{ ...drafting, roleName: "Editing" }];
  expect((await model.commands.setCredits.run({ id, agent: revision })).ok).toBe(true);
  expect(block()).toMatchObject({ creator: author, contributor: editor, agent: revision });
  expect((await model.commands.setCredits.run({ id, agent: [{ ...drafting, with: [CITY] }] })).ok).toBe(false);
  device.tick(5);
  expect((await model.commands.setCredits.run({ id, remove: ["contributor"] })).ok).toBe(true);
  expect(block()?.contributor).toBeUndefined();
  const { with: _partners, ...unlinked } = drafting;
  expect(block()?.agent).toEqual([{ ...unlinked, roleName: "Editing" }]);
  device.tick(5);
  expect((await model.commands.setCredits.run({ id, clear: true })).ok).toBe(true);
  expect(block()?.agent).toBeUndefined();
  expect((await materials())[0]?.agent).toBeUndefined();
  device.dispose();
});

test("agent credits on a collection are independent from the works and only its owner may edit them", async () => {
  const { device, model } = setup();
  const agent = [{ name: "Shelf", roleName: "Curation" }];
  const created = await model.commands.newChannel.run({ title: "Library", agent });
  if (!created.ok) throw new Error("Missing collection");
  const id = created.data.id;
  const channel = async () => {
    const list = await model.commands.channels.run({});
    if (!list.ok) throw new Error("Missing channels");
    return list.data.channels.find((c) => c.id === id);
  };
  expect((await channel())?.agent).toEqual(agent);
  const added = await model.commands.addItem.run({ channel: id, title: "Talk", kind: "text", body: "Notes" });
  if (!added.ok) throw new Error("Missing item");
  const read = await model.commands.show.run({ id: added.data.id });
  expect(read.ok && read.data.block?.agent).toBeUndefined();
  device.as(WRITER);
  await device.settle();
  expect((await model.commands.setCredits.run({ id, collection: true, clear: true })).ok).toBe(false);
  device.as(DESK);
  await device.settle();
  expect((await model.commands.setCredits.run({ id, collection: true, clear: true })).ok).toBe(true);
  expect((await channel())?.agent).toBeUndefined();
  device.dispose();
});

test("a city collection takes independent contribution edits, excluding translation credits", async () => {
  const { device, model, world } = setup();
  device.as(COORD, ["coordinator"]);
  await device.settle();
  const created = await model.commands.newChannel.run({ title: "Talks", owner: CITY });
  if (!created.ok) throw new Error(JSON.stringify(created.error));
  const { id } = created.data;
  const target = { id, collection: true };
  const credits = { contributor: editor, agent: [drafting] };
  expect((await model.commands.setCredits.run({ ...target, translator: editor })).ok).toBe(false);
  expect((await model.commands.setCredits.run({ ...target, ...credits })).ok).toBe(true);
  expect(world().chans.get(id)).toMatchObject(credits);
  device.tick(5);
  expect((await model.commands.setCredits.run({ ...target, clear: true })).ok).toBe(true);
  expect(world().chans.get(id)?.agent).toBeUndefined();
  device.dispose();
});

test("adding an agent to a legacy article never saves the uploader fallback as its creator", async () => {
  const { device, model, world } = setup();
  const work = "old-article";
  const id = idOf(`work:${work}`);
  device.seed(DESK, {
    type: "arc/article",
    key: "old",
    to: CITY,
    at: NOW - 20,
    body: { work, kind: "article", title: "News", lang: "en", file: "bafy-old", size: 42 },
  });
  await device.settle();
  const article = () => world().blocks.get(id);
  expect(article()?.creator?.[0]?.did).toBe(DESK);
  const agent = [{ name: "Assistant", roleName: "Editing" }];
  expect((await model.commands.setCredits.run({ id, articleLanguage: "en", agent })).ok).toBe(true);
  expect(article()?.articleCredits?.get("en")?.creator).toBeUndefined();
  expect(article()?.agent).toEqual(agent);
  expect(article()?.creator).toBeUndefined();
  expect(device.records("arc/sharer")[0]?.body).toEqual({ credits: { agent } });
  device.dispose();
});

test.each([undefined, "Custom summary."])(
  "editing a Recap keeps the edition, byline and sources and refreshes only an automatic summary (%s)",
  async (summary) => {
    const { device, model, world, materials } = setup();
    const work = "recap";
    const ref = "work:recap";
    const id = idOf(ref);
    const title = "Alice on timing";
    const subtitle = "A test of two clocks";
    const lead = "Full introduction. ".repeat(65).trim();
    const image = {
      t: 0,
      kind: "figure" as const,
      text: "",
      photo: "room",
      cid: "bafyroomphotofile",
      alt: "A table",
      mime: "image/jpeg",
      w: 900,
      h: 600,
    };
    const sections = [{ title: "Opening", slide: 0, t: 0, paragraphs: [{ t: 0, text: "Context." }, image] }];
    const {
      cid,
      size,
      ref: blob,
    } = await device.ctx.files.put(articleBytes("en", { title, subtitle, lead, sections }), "application/json");
    const credits = { creator: [{ name: "Alice", roleName: "Speaker" }], contributor: [{ name: "Bob", roleName: "Editor" }] };
    const from = [DESK + "~recording"];
    const cover = { cid: "bafycoverfile", type: "image/jpeg", size: 32000, w: 1200, h: 800 };
    device.seed(DESK, {
      type: "arc/article",
      key: "story",
      to: CITY,
      at: NOW - 20,
      body: {
        work,
        kind: "recap",
        title,
        lang: "en",
        file: cid,
        size,
        blob,
        about: summary ?? lead.slice(0, 1000),
        ...credits,
        from,
        cover,
      },
    });
    device.seed(DESK, { type: "arc/connect", key: "place", to: CITY, at: NOW - 10, body: { chan: DESK + "~notes", to: ref } });
    await device.settle();
    const content = "# " + title + "\n\n### " + subtitle + "\n\n" + lead + "\n\n## Opening @0:00\n\n[0:00] Context.\n\n![](photo:room)\n";
    const read = await model.commands.readRange.run({ ref, part: "article", lang: "en" });
    expect(read).toMatchObject({ ok: true, data: { content } });
    if (!read.ok) throw new Error(JSON.stringify(read.error));
    const revised = "New introduction. ".repeat(70).trim();
    const markdown = read.data.content.replace(lead, revised);
    device.tick(1);
    expect(await model.commands.saveArticle.run({ id, lang: "en", markdown })).toMatchObject({ ok: true });
    expect(await model.commands.readRange.run({ ref, part: "article", lang: "en" })).toMatchObject({
      ok: true,
      data: { content: markdown },
    });
    const block = world().blocks.get(id);
    expect(block?.articles?.get("en")).toMatchObject({ title, subtitle, lead: revised, sections });
    expect(block?.articleCredits?.get("en")).toMatchObject(credits);
    expect(device.records("arc/article").at(-1)?.body).toMatchObject({ ...credits, from, cover, about: summary ?? revised.slice(0, 1000) });
    expect((await materials()).find((item) => item.ref === ref)?.article?.articles[0]).toMatchObject(credits);
    device.dispose();
  },
);

test.each([
  { deck: false, changeEditor: false },
  { deck: false, changeEditor: true },
  { deck: true, changeEditor: false },
  { deck: true, changeEditor: true },
])("a text edit respects cleared speaker credits (deck $deck, new editor $changeEditor)", async ({ deck, changeEditor }) => {
  const { device, model, world, materials } = setup();
  const creator = [{ did: WRITER, name: "Alice", roleName: "Speaker" }];
  const event = DESK + "~talk";
  device.seed(DESK, {
    type: "ev/event",
    key: "talk",
    to: CITY,
    at: NOW - 100,
    body: {
      title: "Session",
      start: NOW,
      end: NOW + 3_600_000,
      place: "Room",
      about: "",
      agenda: [{ at: NOW, title: "Talk", who: "Alice", by: WRITER }],
    },
  });
  const deckRef = DESK + "~deck";
  if (deck)
    device.seed(DESK, {
      type: "arc/deck",
      key: "deck",
      to: CITY,
      at: NOW - 80,
      body: { title: "Talk", pages: 1, files: [{ cid: "bafy-deck", type: "application/pdf", size: 20 }], creator, event },
    });
  const ref = deck ? "deck:" + deckRef : "work:session";
  const id = idOf(ref);
  device.seed(DESK, {
    type: "arc/article",
    key: "story",
    to: CITY,
    at: NOW - 60,
    body: {
      ...(deck ? { deck: deckRef } : { work: "session", event, title: "Talk", kind: "recap" }),
      lang: "en",
      file: "bafy-old",
      size: 20,
      creator,
    },
  });
  device.seed(DESK, {
    type: "arc/connect",
    key: "filed",
    to: CITY,
    at: NOW - 40,
    body: { chan: DESK + "~notes", to: deck ? deckRef : ref },
  });
  await device.settle();
  const edition = () => world().blocks.get(id)?.articleCredits?.get("en");
  const listed = async () => (await materials()).find((m) => m.ref === ref)?.article?.articles.find((a) => a.lang === "en");
  expect(edition()?.creator).toEqual(creator);
  expect(await model.commands.setCredits.run({ id, articleLanguage: "en", clear: true })).toMatchObject({ ok: true });
  expect(edition()?.creditsCleared).toBe(true);
  expect((await listed())?.creditsCleared).toBe(true);
  if (changeEditor) device.as(COORD, ["coordinator"]);
  device.tick(5);
  const markdown = "# Talk\n\nA short introduction.\n\n## Session\n\nRevised text.";
  expect(await model.commands.saveArticle.run({ id, lang: "en", markdown })).toMatchObject({ ok: true });
  expect(edition()?.by).toBe(changeEditor ? COORD : DESK);
  expect(edition()?.creator).toBeUndefined();
  expect(edition()?.creditsCleared).toBe(true);
  expect((await listed())?.creator).toBeUndefined();
  expect((await listed())?.creditsCleared).toBe(true);
  device.tick(5);
  expect(await model.commands.saveArticle.run({ id, lang: "en", markdown, creator })).toMatchObject({ ok: true });
  expect(edition()?.creator).toEqual(creator);
  expect((await listed())?.creator).toEqual(creator);
  device.dispose();
});

test("standalone Articles reject unauthorized updates, translation injections, and hide/open marks from guests and non-owner co-authors", async () => {
  const { device, model, world, materials } = setup();
  const publishArticle = (
    model.commands as unknown as {
      publishArticle?: {
        run: (args: Record<string, unknown>) => Promise<{ ok: boolean; error?: { code?: string }; data?: Record<string, unknown> }>;
      };
    }
  ).publishArticle;
  expect(publishArticle).toBeDefined();
  if (!publishArticle) {
    device.dispose();
    return;
  }

  const coAuthors = [
    { did: DESK, name: "Desk", roleName: "Author" },
    { did: WRITER, name: "Writer", roleName: "Author" },
  ];
  const created = await publishArticle.run({
    work: "article-owned",
    lang: "en",
    manuscript: JSON.stringify({
      title: "Owned Essay",
      lead: "Original summary.",
      sections: [{ t: 0, slide: 0, title: "Part 1", paragraphs: [{ t: 0, text: "Original text." }] }],
    }),
    creator: coAuthors,
  });
  expect(created).toMatchObject({ ok: true });
  const id = idOf("work:article-owned");

  device.as("did:web:stranger.example", []);
  expect(
    await publishArticle.run({
      work: "article-owned-stranger",
      lang: "en",
      manuscript: JSON.stringify({
        title: "Stranger Essay",
        sections: [{ t: 0, slide: 0, paragraphs: [{ t: 0, text: "No resident seat." }] }],
      }),
    }),
  ).toMatchObject({ ok: false, error: { code: "forbidden" } });

  device.as(WRITER, []);
  expect(
    await publishArticle.run({
      work: "article-owned",
      lang: "en",
      manuscript: JSON.stringify({
        title: "Hijacked Title",
        sections: [{ t: 0, slide: 0, paragraphs: [{ t: 0, text: "Hijacked text." }] }],
      }),
    }),
  ).toMatchObject({ ok: false, error: { code: "forbidden" } });
  expect(
    await publishArticle.run({
      work: "article-owned",
      lang: "zh-Hans",
      manuscript: JSON.stringify({
        title: "伪造译本",
        sections: [{ t: 0, slide: 0, paragraphs: [{ t: 0, text: "未授权译文。" }] }],
      }),
    }),
  ).toMatchObject({ ok: false, error: { code: "forbidden" } });
  expect(
    await model.commands.saveArticle.run({
      id,
      lang: "zh-Hans",
      markdown: "# 伪造译本\n\n摘要\n\n## 第一节\n\n未授权内容。\n",
    }),
  ).toMatchObject({ ok: false, error: { code: "forbidden" } });
  expect(await model.commands.remove.run({ id: "work:article-owned", mode: "hide" })).toMatchObject({
    ok: false,
    error: { code: "forbidden" },
  });

  const spoofBytes = articleBytes("zh-Hans", {
    title: "Spoofed Direct Seed",
    lead: "Spoof",
    sections: [{ t: 0, slide: 0, title: "S1", paragraphs: [{ t: 0, text: "Spoofed." }] }],
  });
  const spoofPut = await device.ctx.files.put(spoofBytes, "application/json");
  device.seed(WRITER, {
    type: "arc/article",
    key: "article-owned:zh-Hans",
    to: CITY,
    at: NOW + 50,
    body: {
      kind: "article",
      work: "article-owned",
      title: "Spoofed Direct Seed",
      lang: "zh-Hans",
      file: spoofPut.cid,
      size: spoofPut.size,
    },
  });
  await device.settle();
  expect(world().blocks.get(id)?.articleCredits?.has("zh-Hans")).toBe(false);
  const publicItem = (await materials()).find((m) => m.ref === "work:article-owned");
  expect(publicItem?.article?.articles.map((a) => a.lang)).toEqual(["en"]);

  device.as(DESK, []);
  expect(await model.commands.remove.run({ id: "work:article-owned", mode: "hide" })).toMatchObject({ ok: true });
  device.as(WRITER, []);
  expect(await model.commands.remove.run({ id: "work:article-owned", mode: "open" })).toMatchObject({
    ok: false,
    error: { code: "forbidden" },
  });
  device.dispose();
});

test("archive strips city self-credits on post/note, arc/channel, catalog byline, and cleanSharer while preserving volunteer roles", async () => {
  const { readByline } = await import("../src/byline.ts");
  const { cleanSharer } = await import("../src/fold.ts");

  const bylineText = "Author: ZuChiangMai\nAuthor: Alice";
  expect(
    readByline(
      [
        { role: "Author", name: "ZuChiangMai", evidence: "Author: ZuChiangMai" },
        { role: "Author", name: "Alice", evidence: "Author: Alice" },
      ],
      bylineText,
      { did: CITY, label: "ZuChiangMai" },
    ),
  ).toEqual([{ name: "Alice", roleName: "Writing" }]);

  expect(cleanSharer({ by: CITY }, { did: CITY, label: "ZuChiangMai" })).toBeNull();
  expect(cleanSharer({ who: "ZuChiangMai" }, { did: CITY, label: "ZuChiangMai" })).toBeNull();
  expect(cleanSharer({ who: "Shaka" }, { did: CITY, label: "ZuChiangMai" })).toEqual({ who: "Shaka" });

  const device = start(archive, {
    me: COORD,
    city: CITY,
    label: "ZuChiangMai",
    residents: [DESK, COORD, WRITER],
    roles: ["coordinator"],
    now: NOW,
    offline: true,
  });
  const SHAKA = "did:web:shaka.example";
  const VALEN = "did:web:valen.example";
  device.seed(COORD, {
    type: "arc/channel",
    key: "chan-bio",
    to: CITY,
    at: NOW - 100,
    body: {
      title: "Biotech",
      creator: [
        { did: CITY, name: "ZuChiangMai" },
        { did: SHAKA, name: "Shaka", roleName: "Recorder" },
        { did: VALEN, name: "Valen", roleName: "Photographer" },
      ],
    },
  });
  device.seed(COORD, {
    type: "post/note",
    key: "note-city",
    to: CITY,
    at: NOW - 90,
    body: {
      segments: ["Thread"],
      receipts: [{ platform: "x", id: "99", url: "https://x.com/example/status/99" }],
      creator: [
        { did: CITY, name: "ZuChiangMai" },
        { did: WRITER, name: "Writer" },
      ],
    },
  });
  device.seed(COORD, {
    type: "arc/item",
    key: "item-cat",
    to: CITY,
    at: NOW - 80,
    body: {
      kind: "text",
      title: "Notes",
      text: "Body text",
      sharer: { by: CITY },
    },
  });
  device.seed(COORD, {
    type: "arc/edit",
    key: `${COORD}~item-cat`,
    to: CITY,
    at: NOW - 70,
    body: {
      catalog: {
        byline: [
          { name: "ZuChiangMai", roleName: "Author" },
          { name: "Shaka", roleName: "Recorder" },
        ],
        entries: [{ lang: "en", title: "Notes", summary: "Summary", keywords: ["notes"] }],
      },
    },
  });
  await device.settle();
  const world = device.model<ArchiveModel>("archive").sources.archive.getSnapshot();
  const chan = [...world.chans.values()].find((c) => c.title === "Biotech");
  expect(chan?.creator).toEqual([
    { did: SHAKA, name: "Shaka", roleName: "Recorder" },
    { did: VALEN, name: "Valen", roleName: "Photographer" },
  ]);
  const noteBlock = [...world.blocks.values()].find((b) => b.kind === "post" && b.title === "Thread");
  expect(noteBlock?.creator).toEqual([{ did: WRITER, name: "Writer" }]);
  const catBlock = [...world.blocks.values()].find((b) => b.title === "Notes");
  expect(catBlock?.sharer).toBeNull();
  expect(catBlock?.creator).toEqual([{ name: "Shaka", roleName: "Recorder" }]);
  device.dispose();
});
