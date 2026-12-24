import { expect, test } from "vitest";
import { type AppContext, checkUnit, creatorCatalogueUnit, PAGE_SERVICES, recapBlockId } from "../src/index.ts";
import { start } from "../src/testing.ts";

const city = "did:zu:city";
const speaker = "did:web:speaker.example";
const host = "did:web:host.example";
const editor = "did:web:editor.example";
const publisher = "did:web:publisher.example";
const seat = "did:seat:bafyreiaukcick4csgzcof2dkniykspgpkjct43bn2grkhwlxas7z5rguvq";
const event = `${host}~forum`;
const source = `${publisher}~slides`;
const at = 1_800_000_000_000;
const probe = {
  name: "creator-probe",
  inject: { required: [...PAGE_SERVICES] } as const,
  grants: {},
  apply(_ctx: AppContext<(typeof PAGE_SERVICES)[number]>) {},
};

function example() {
  const device = start(probe, { me: publisher, residents: [speaker, host, editor, publisher], now: at });
  device.office("coordinator", [host]);
  device.seed(host, {
    type: "ev/event",
    key: "forum",
    to: city,
    at: at - 10_000,
    body: {
      title: "Field notes",
      start: at,
      end: at + 3_600_000,
      tz: "UTC",
      place: "Hall",
      about: "",
      agenda: [
        { at, title: "A walk", who: "A", by: seat },
        { at: at + 1, title: "Questions", who: "A", by: speaker },
      ],
    },
  });
  device.seed(publisher, {
    type: "arc/item",
    key: "slides",
    to: city,
    at: at - 9_000,
    body: { kind: "note", title: "Slides", text: "Notes", creator: [{ did: seat }], event },
  });
  device.seed(publisher, {
    type: "arc/item",
    key: "summary",
    to: city,
    at: at - 8_000,
    body: { kind: "note", title: "Summary", creator: [{ did: editor }], event, from: [source] },
  });
  device.seed(publisher, {
    type: "arc/item",
    key: "legacy",
    to: city,
    at: at - 7_000,
    body: { kind: "note", title: "Uploaded", sharer: { by: speaker }, event },
  });
  const receipts = [
    { platform: "x", id: "1", url: "https://posts.example/1" },
    { platform: "web", id: "2", url: "https://posts.example/2" },
  ];
  const post = (key: string, body: object) =>
    device.seed(publisher, {
      type: "post/note",
      key,
      to: city,
      at: at - 100,
      body: { segments: [key], text: key, receipts, ...body },
    });
  post("story", { creator: [{ did: editor }], event, from: [source, `${publisher}~missing`] });
  post("followup", { from: [source] });
  post("mine", { creator: [{ did: seat }, { did: speaker }], event, from: [source] });
  post("unsafe", { event, receipts: [{ platform: "web", id: "u", url: "https://someone@posts.example/3" }] });
  post("draft", { event, receipts: [] });
  const unit = creatorCatalogueUnit(city, "probe.credits");
  const view = device.ctx.city.now();
  const claimed = { ...view, seatDids: { [seat]: speaker } };
  return { device, unit, view, claimed, post };
}

test("event assistants follow resolved seats, keep contributor references as written and omit stale links", () => {
  const { device, unit, view, claimed } = example();
  for (const key of ["talk", "also-editor"]) {
    device.seed(host, {
      type: "ev/event",
      key,
      to: city,
      at: at - 500,
      body: {
        title: key,
        start: at,
        end: at + 3600000,
        place: "Hall",
        about: "",
        agenda: [{ at, title: "Panel", who: "A", by: seat }],
        ...(key === "also-editor" ? { contributor: [{ did: seat, roleName: "Editor" }] } : {}),
        agent: [{ name: "Interpreter", roleName: "Live interpretation", with: [seat, host, publisher] }],
      },
    });
  }
  const folded = checkUnit(unit, device.records());
  const links = (key: string, cityView: typeof view) => folded.resolve(cityView).read(`zu://${host}/ev/event/${key}`)?.agent?.[0]?.with;
  expect(links("talk", view)).toEqual([seat, host]);
  expect(links("talk", claimed)).toEqual([speaker, host]);
  expect(links("also-editor", claimed)).toEqual([seat, host]);
  expect(links("talk", view)).toEqual([seat, host]);
  device.dispose();
});

test("agent work stays on its own edition, separate from creator profile membership", () => {
  const { device, unit, claimed, post } = example();
  const contributor = [{ did: editor, roleName: "Editor" }];
  const agent = [{ name: "Recap Agent", operator: { did: host }, model: "example/writer-3.2", roleName: "Drafting", with: [editor] }];
  const creator = [{ did: speaker, roleName: "Speaker" }];
  for (const lang of ["en", "fr"]) {
    device.seed(publisher, {
      type: "arc/article",
      key: `recap-${lang}`,
      to: city,
      at: at - 200,
      body: {
        kind: "recap",
        work: "edited",
        title: "A recap",
        event,
        lang,
        file: "manuscript",
        size: 100,
        creator,
        ...(lang === "en" ? { contributor, agent } : {}),
      },
    });
  }
  device.seed(publisher, {
    type: "arc/article",
    key: "agent-only",
    to: city,
    at: at - 100,
    body: {
      kind: "article",
      title: "Minutes",
      lang: "en",
      file: "minutes",
      size: 100,
      agent: [{ model: "example/transcriber", roleName: "Transcription" }],
    },
  });
  post("collaboration", { creator, contributor, agent });
  const index = checkUnit(unit, device.records()).resolve(claimed);
  const id = `zu://${publisher}/arc/article/recap-en`;
  expect(index.read(id)).toMatchObject({ creator, contributor, agent });
  expect(index.read(`zu://${publisher}/arc/article/recap-fr`)).not.toHaveProperty("agent");
  expect(index.read(`zu://${publisher}/post/note/collaboration`)).toMatchObject({ creator, contributor, agent });
  expect(index.read(`zu://${publisher}/arc/article/agent-only`)).toMatchObject({ agent: [{ model: "example/transcriber" }] });
  expect(index.read(`zu://${publisher}/arc/article/agent-only`)).not.toHaveProperty("creator");
  expect(index.profile(editor).some((e) => e.id === id)).toBe(false);
  expect(index.profile(host).map((e) => [e.name, e.role])).toEqual([
    ["Field notes", "performer"],
    ["mine", "related"],
    ["story", "related"],
  ]);
  expect(index.profile(publisher)).toEqual([]);
  device.dispose();
});

test("a post can credit one person and cover someone else's talk or work without giving either role to the uploader", () => {
  const { device, unit, claimed, view } = example();
  const folded = checkUnit(unit, device.records());
  const index = folded.resolve(claimed);
  expect(index.people).toEqual([speaker, seat, editor, host].sort());
  expect(folded.resolve({ ...claimed, did: "did:web:other.example" }).people).toEqual([]);
  const rows = index.profile(speaker);
  expect(checkUnit({ ...unit, view: (s) => unit.view(s).resolve(claimed).profile(speaker) }, device.records())).toEqual(rows);
  expect(rows).toEqual(index.profile(seat));
  expect(rows.map((r) => [r.name, r.role])).toEqual(
    expect.arrayContaining([
      ["Field notes", "performer"],
      ["Slides", "creator"],
      ["story", "related"],
      ["followup", "related"],
      ["mine", "creator"],
    ]),
  );
  expect(rows).toHaveLength(5);
  expect(rows.find((r) => r.name === "story")).toMatchObject({
    id: `zu://${publisher}/post/note/story`,
    event: `zu://${host}/ev/event/forum`,
    isBasedOn: [`zu://${publisher}/arc/item/slides`],
    href: expect.stringMatching(/^\/archive\/b\//),
    url: "https://posts.example/1",
  });
  expect(
    index
      .profile(editor)
      .map((r) => r.name)
      .sort(),
  ).toEqual(["Summary", "story"]);
  expect(index.profile(host).map((e) => [e.name, e.role])).toEqual([
    ["Field notes", "performer"],
    ["mine", "related"],
    ["story", "related"],
  ]);
  expect(index.profile(publisher)).toEqual([]);
  expect(
    folded
      .resolve(view)
      .profile(speaker)
      .some((r) => r.name === "Slides"),
  ).toBe(false);
  expect(
    folded
      .resolve(view)
      .profile(seat)
      .some((r) => r.name === "Slides"),
  ).toBe(true);
});

test("object readings follow public Zu references and exclude navigation, reporting and operation metadata", () => {
  const { device, unit, claimed } = example();
  const index = checkUnit(unit, device.records()).resolve(claimed);
  const id = `zu://${publisher}/post/note/story`;
  const ev = `zu://${host}/ev/event/forum`;
  const slides = `zu://${publisher}/arc/item/slides`;
  expect(index.read(id)).toEqual({ id, type: "CreativeWork", name: "story", creator: [{ did: editor }], event: ev, isBasedOn: [slides] });
  expect(index.read(slides)).toEqual({ id: slides, type: "CreativeWork", name: "Slides", creator: [{ did: seat }], event: ev });
  expect(index.read(ev)).toEqual({
    id: ev,
    type: "Event",
    name: "Field notes",
    performer: [{ did: speaker, name: "A" }],
    organizer: [{ did: host }],
  });
  expect(index.read(`zu://${publisher}/arc/item/legacy`)).toEqual({
    id: `zu://${publisher}/arc/item/legacy`,
    name: "Uploaded",
    type: "CreativeWork",
    event: ev,
  });
  expect(index.read(`zu://${publisher}/post/note/draft`)).toBeUndefined();
  expect(index.read(`zu://${seat}/ev/event/forum`)).toBeUndefined();
  expect(
    checkUnit(unit, device.records())
      .resolve({ ...claimed, did: "did:web:away.example" })
      .read(id),
  ).toBeUndefined();
});

test.each(["link", "polis"] as const)("keeps nonpublic %s events out of a visitor's related posts", (scope) => {
  const { device, unit, claimed, post } = example();
  device.seed(host, {
    type: "ev/event",
    key: "private",
    to: city,
    at,
    body: {
      title: "Restricted",
      start: at,
      end: at + 300_000,
      place: "Hall",
      about: "",
      scope,
      agenda: [{ at, title: "Questions", who: "B", by: editor }],
    },
  });
  post("note-public", { creator: [{ did: speaker }], event: `${host}~private` });
  const read = checkUnit(unit, device.records());
  const guest = read.resolve({ ...claimed, resident: false });
  expect(guest.profile(editor).map((r) => r.name)).not.toContain("note-public");
  expect(guest.profile(editor).map((r) => r.name)).not.toContain("Restricted");
  expect(guest.profile(speaker).find((r) => r.name === "note-public")).not.toHaveProperty("event");
  expect(
    read
      .resolve(claimed)
      .profile(editor)
      .some((r) => r.name === "Restricted"),
  ).toBe(scope === "polis");
});

test("hidden works, draft receipts and hidden posts leave no direct or reverse link", () => {
  const { device, unit, claimed } = example();
  for (const key of [source, `${publisher}~post-story`, `${publisher}~mine`]) {
    device.seed(publisher, { type: "arc/mark", key, to: city, at, body: { to: "hide" } });
  }
  const rows = checkUnit(unit, device.records()).resolve(claimed);
  expect(rows.read(`zu://${publisher}/arc/item/slides`)).toBeUndefined();
  expect(rows.read(`zu://${publisher}/post/note/story`)).toBeUndefined();
  expect(rows.profile(speaker).map((r) => r.name)).toEqual(["Field notes"]);
  expect(rows.profile(editor).map((r) => r.name)).toEqual(["Summary"]);
  expect(rows.profile(editor)[0]).not.toHaveProperty("isBasedOn");
});

test("creator links open the original manuscript and each translation at the requested language", () => {
  const { device, unit, view } = example();
  device.seed(publisher, {
    type: "arc/deck",
    key: "talk",
    to: city,
    at: at - 3000,
    body: {
      event,
      title: "Talk",
      pages: 1,
      files: [{ cid: "bafy-deck", type: "application/pdf", size: 320, name: "talk.pdf" }],
    },
  });
  for (const lang of ["", "zh-Hans"]) {
    device.seed(publisher, {
      type: "arc/article",
      key: `text-${lang || "original"}`,
      to: city,
      at: at - 2000,
      body: { deck: `${publisher}~talk`, lang, file: "bafy-manuscript", size: 100, creator: [{ did: seat }] },
    });
  }
  const index = checkUnit(unit, device.records()).resolve(view);
  const articles = index.profile(seat).filter((row) => row.kind === "article");
  expect(articles).toHaveLength(2);
  for (const row of articles) {
    const url = new URL(row.href, "https://example.org");
    expect(url.searchParams.get("article")).toBe(row.lang);
  }
  const eventId = `zu://${host}/ev/event/forum`;
  expect(
    index
      .eventArticles(eventId)
      .map((row) => row.lang)
      .sort(),
  ).toEqual(["", "zh-Hans"]);
  expect(index.subject(seat)).toBe(seat);
  const resolved = checkUnit(unit, device.records()).resolve({ ...view, seatDids: { [seat]: speaker } });
  expect(resolved.subject(seat)).toBe(speaker);
  expect(resolved.eventArticles(eventId)).toHaveLength(2);
});

test("indexes standalone slide-less Recaps with event photos and authored Articles separately from event talk recaps", () => {
  const author = "did:web:author.example";
  const device = start(probe, { me: publisher, residents: [speaker, host, editor, publisher, author], now: at });
  device.office("coordinator", [host]);
  device.seed(host, {
    type: "ev/event",
    key: "roundtable",
    to: city,
    at: at - 20_000,
    body: {
      title: "Sleep Roundtable",
      start: at,
      end: at + 3_600_000,
      tz: "UTC",
      place: "Garden",
      about: "Audio roundtable without slides",
      agenda: [{ at, title: "Discussion", who: "Alice", by: speaker }],
    },
  });
  const evRef = `${host}~roundtable`;
  const photoRef = `${publisher}~stage-photo`;
  device.seed(publisher, {
    type: "arc/file",
    key: "stage-photo",
    to: city,
    at: at - 18_000,
    body: {
      kind: "image",
      title: "Stage Photo",
      event: evRef,
      file: { cid: "bafy-stage-photo", type: "image/jpeg", size: 48_000, name: "stage.jpg" },
      w: 1600,
      h: 1000,
    },
  });
  device.seed(publisher, {
    type: "arc/article",
    key: "roundtable-recap:en",
    to: city,
    at: at - 15_000,
    body: {
      kind: "recap",
      work: "roundtable-recap",
      title: "Sleep Roundtable Recap",
      event: evRef,
      from: [photoRef],
      lang: "en",
      file: "bafy-roundtable-en",
      size: 1400,
      creator: [{ did: editor, name: "Bob", roleName: "Compiler" }],
    },
  });
  device.seed(publisher, {
    type: "arc/article",
    key: "roundtable-recap:zh-Hans",
    to: city,
    at: at - 14_000,
    body: {
      kind: "recap",
      work: "roundtable-recap",
      event: evRef,
      lang: "zh-Hans",
      file: "bafy-roundtable-zh",
      size: 1520,
      creator: [{ did: editor, name: "Bob", roleName: "Compiler" }],
    },
  });

  device.seed(author, {
    type: "arc/article",
    key: "independent-essay:en",
    to: city,
    at: at - 10_000,
    body: {
      kind: "article",
      title: "Independent Original Essay",
      event: evRef,
      lang: "en",
      file: "bafy-independent-en",
      size: 1800,
    },
  });

  const unit = creatorCatalogueUnit(city, "probe.standalone");
  const index = checkUnit(unit, device.records()).resolve(device.ctx.city.now());

  const eventId = `zu://${host}/ev/event/roundtable`;
  const recaps = index.eventArticles(eventId);
  expect(recaps).toHaveLength(2);
  expect(recaps.map((r) => [r.lang, r.workKind])).toEqual(
    expect.arrayContaining([
      ["en", "recap"],
      ["zh-Hans", "recap"],
    ]),
  );

  const enRecapId = `zu://${publisher}/arc/article/roundtable-recap:en`;
  const recapSource = index.source(enRecapId);
  expect(recapSource).toEqual({
    kind: "article",
    workKind: "recap",
    code: expect.any(String),
    article: { lang: "en", cid: "bafy-roundtable-en", size: 1400 },
    pages: 0,
    photos: [
      {
        key: recapBlockId(photoRef),
        cid: "bafy-stage-photo",
        type: "image/jpeg",
        size: 48_000,
        name: "Stage Photo",
      },
    ],
  });

  expect(index.read(enRecapId)).toEqual({
    id: enRecapId,
    type: "CreativeWork",
    name: "Sleep Roundtable Recap",
    event: eventId,
    isBasedOn: [`zu://${publisher}/arc/file/stage-photo`],
    creator: [
      { did: speaker, name: "Alice", roleName: "Speaker" },
      { did: editor, name: "Bob", roleName: "Editor" },
    ],
  });

  expect(index.profile(speaker).some((r) => r.id === enRecapId && r.workKind === "recap")).toBe(true);
  expect(index.profile(editor).some((r) => r.id === enRecapId && r.workKind === "recap")).toBe(true);

  const essayId = `zu://${author}/arc/article/independent-essay:en`;
  const authorProfile = index.profile(author);
  expect(authorProfile).toHaveLength(1);
  expect(authorProfile[0]).toMatchObject({
    id: essayId,
    kind: "article",
    workKind: "article",
    role: "creator",
    name: "Independent Original Essay",
    creator: [{ did: author, roleName: "Author" }],
  });
  expect(index.source(essayId)).toMatchObject({
    kind: "article",
    workKind: "article",
    pages: 0,
    article: { lang: "en", cid: "bafy-independent-en", size: 1800 },
  });
  expect(recaps.some((r) => r.id === essayId)).toBe(false);
});

test("keeps name-only speakers unlinked, classifies post/note as related, and propagates cover and about", () => {
  const tom = "did:web:tom.example";
  const coSpeaker = "did:web:cospeaker.example";
  const device = start(probe, { me: publisher, residents: [tom, coSpeaker, host, editor, publisher], now: at });
  device.office("coordinator", [host]);

  const evNamedRef = `${host}~talk-named`;
  device.seed(host, {
    type: "ev/event",
    key: "talk-named",
    to: city,
    at: at - 30_000,
    body: {
      title: "Sanderson Lecture",
      start: at,
      end: at + 3_600_000,
      tz: "UTC",
      place: "Main Hall",
      about: "",
      agenda: [
        { at, title: "Part 1", who: "Tom Sanderson", by: tom },
        { at: at + 1000, title: "Part 2", who: "Co Speaker", by: coSpeaker },
      ],
    },
  });

  device.seed(publisher, {
    type: "arc/article",
    key: "sanderson-recap:en",
    to: city,
    at: at - 25_000,
    body: {
      kind: "recap",
      work: "sanderson-recap",
      title: "Sanderson Lecture Recap",
      about: "Key findings from the morning lecture.",
      event: evNamedRef,
      lang: "en",
      file: "bafkrei-sanderson-en",
      size: 2100,
      cover: { cid: "bafkrei-sanderson-cover", type: "image/jpeg", size: 64_000, w: 1600, h: 900 },
      creator: [
        { name: "  tom   sanderson ", roleName: "Speaker" },
        { did: editor, name: "Editorial", roleName: "Editor" },
      ],
    },
  });

  const evAliasRef = `${host}~talk-alias`;
  device.seed(host, {
    type: "ev/event",
    key: "talk-alias",
    to: city,
    at: at - 20_000,
    body: {
      title: "Solo Workshop",
      start: at,
      end: at + 3_600_000,
      tz: "UTC",
      place: "Studio",
      about: "",
      agenda: [{ at, title: "Session", who: "Tom Sanderson", by: tom }],
    },
  });

  device.seed(publisher, {
    type: "arc/article",
    key: "alias-recap:en",
    to: city,
    at: at - 15_000,
    body: {
      kind: "recap",
      work: "alias-recap",
      title: "Solo Workshop Recap",
      event: evAliasRef,
      lang: "en",
      file: "bafkrei-alias-en",
      size: 1800,
      creator: [{ name: "Dr. T.S.", roleName: "Speaker" }],
    },
  });

  device.seed(publisher, {
    type: "post/note",
    key: "copied-credit-post",
    to: city,
    at: at - 5_000,
    body: {
      event: evNamedRef,
      segments: ["Thread recap"],
      text: "Thread recap",
      creator: [{ did: tom, name: "Tom Sanderson", roleName: "Speaker" }],
      receipts: [{ platform: "x", id: "99", url: "https://x.com/example/status/99" }],
    },
  });

  const unit = creatorCatalogueUnit(city, "probe.enrichment");
  const index = checkUnit(unit, device.records()).resolve(device.ctx.city.now());

  const namedRecapId = `zu://${publisher}/arc/article/sanderson-recap:en`;
  const aliasRecapId = `zu://${publisher}/arc/article/alias-recap:en`;
  const postId = `zu://${publisher}/post/note/copied-credit-post`;

  expect(index.read(namedRecapId)?.creator).toEqual([
    { did: tom, name: "tom sanderson", roleName: "Speaker" },
    { did: coSpeaker, name: "Co Speaker", roleName: "Speaker" },
    { did: editor, name: "Editorial", roleName: "Editor" },
  ]);
  expect(index.profile(coSpeaker).some((r) => r.id === namedRecapId)).toBe(true);

  const tomRows = index.profile(tom);
  expect(tomRows.some((r) => r.id === namedRecapId)).toBe(true);
  expect(index.eventArticles("zu://" + host + "/ev/event/talk-named").find((r) => r.id === namedRecapId)).toMatchObject({
    role: "creator",
    about: "Key findings from the morning lecture.",
    coverCid: "bafkrei-sanderson-cover",
    cover: { cid: "bafkrei-sanderson-cover", type: "image/jpeg", size: 64_000, w: 1600, h: 900 },
  });
  expect(index.source(namedRecapId)).toMatchObject({
    kind: "article",
    workKind: "recap",
    about: "Key findings from the morning lecture.",
    cover: { cid: "bafkrei-sanderson-cover", type: "image/jpeg", size: 64_000, w: 1600, h: 900 },
  });

  expect(tomRows.some((r) => r.id === aliasRecapId)).toBe(false);
  expect(index.read(aliasRecapId)?.creator).toEqual([{ name: "Dr. T.S.", roleName: "Speaker" }]);

  expect(tomRows.find((r) => r.id === postId)).toMatchObject({
    kind: "post",
    role: "related",
  });
});

test("preserves unplaced companion inline images, per-edition DeckArticleRef metadata, and enforces original Article author attribution", () => {
  const lin = "did:web:lin.example";
  const coAuthor = "did:web:coauthor.example";
  const sameNameOther = "did:web:other-lin.example";
  const oldHex = "a".repeat(64);
  const v02StandIn = `did:v02:${oldHex}`;
  const v02Linked = "did:web:linked-v02.example";
  const device = start(probe, {
    me: publisher,
    residents: [speaker, host, editor, publisher, lin, coAuthor, sameNameOther, v02Linked],
    now: at,
  });
  device.office("coordinator", [host]);

  device.seed(city, {
    type: "v02/link",
    key: oldHex,
    to: city,
    at: at - 50_000,
    body: { id: oldHex, did: v02Linked },
  });

  device.seed(lin, {
    type: "arc/file",
    key: "walk-img-0",
    to: city,
    at: at - 12_000,
    body: {
      kind: "image",
      title: "Mountain Path",
      file: { cid: "bafy-walk-img-0", type: "image/jpeg", size: 32_100, name: "path.jpg" },
      w: 1200,
      h: 800,
    },
  });
  device.seed(lin, {
    type: "arc/file",
    key: "walk-fig-0",
    to: city,
    at: at - 11_900,
    body: {
      kind: "image",
      title: "Elevation Diagram",
      file: { cid: "bafy-walk-fig-0", type: "image/png", size: 18_400, name: "diagram.png" },
      w: 1000,
      h: 600,
    },
  });

  device.seed(lin, {
    type: "arc/article",
    key: "walking-home:en",
    to: city,
    at: at - 11_000,
    body: {
      kind: "article",
      work: "walking-home",
      title: "Walking Home",
      about: "Notes from the ridge.",
      from: [`${lin}~walk-img-0`, `${lin}~walk-fig-0`],
      lang: "en",
      file: "bafy-walking-en",
      size: 1600,
      creator: [{ did: lin, name: "Lin", roleName: "Author" }],
    },
  });
  device.seed(lin, {
    type: "arc/article",
    key: "walking-home:zh-Hant",
    to: city,
    at: at - 10_500,
    body: {
      kind: "article",
      work: "walking-home",
      title: "山中歸途",
      about: "山脊隨筆。",
      from: [`${lin}~walk-img-0`, `${lin}~walk-fig-0`],
      lang: "zh-Hant",
      file: "bafy-walking-hant",
      size: 1700,
      creator: [{ did: lin, name: "Lin", roleName: "Author" }],
    },
  });

  device.seed(lin, {
    type: "arc/article",
    key: "joint-notes:en",
    to: city,
    at: at - 9_500,
    body: {
      kind: "article",
      work: "joint-notes",
      title: "Joint Field Notes",
      about: "Written by two authors.",
      lang: "en",
      file: "bafy-joint-en",
      size: 1500,
      creator: [
        { did: lin, name: "Lin", roleName: "Author" },
        { did: coAuthor, name: "Mei", roleName: "Author" },
      ],
    },
  });

  device.seed(publisher, {
    type: "arc/article",
    key: "edited-only:en",
    to: city,
    at: at - 9_000,
    body: {
      kind: "article",
      work: "edited-only",
      title: "Edited Compilation",
      lang: "en",
      file: "bafy-edited-only",
      size: 1200,
      creator: [{ did: editor, name: "Editorial", roleName: "Editor" }],
    },
  });

  device.seed(publisher, {
    type: "arc/article",
    key: "speaker-only:en",
    to: city,
    at: at - 8_900,
    body: {
      kind: "article",
      work: "speaker-only",
      title: "Spoken Remarks",
      lang: "en",
      file: "bafy-speaker-only",
      size: 1200,
      creator: [{ did: speaker, name: "Speaker A", roleName: "Speaker" }],
    },
  });

  device.seed(publisher, {
    type: "arc/article",
    key: "translator-only:en",
    to: city,
    at: at - 8_800,
    body: {
      kind: "article",
      work: "translator-only",
      title: "Translated Piece",
      lang: "en",
      file: "bafy-tr-only",
      size: 1200,
      translator: [{ did: editor, name: "Editorial" }],
      contributor: [{ did: speaker, name: "Speaker A" }],
    },
  });

  device.seed(sameNameOther, {
    type: "arc/article",
    key: "other-lin-essay:en",
    to: city,
    at: at - 8_700,
    body: {
      kind: "article",
      work: "other-lin-essay",
      title: "Another Lin Essay",
      lang: "en",
      file: "bafy-other-lin",
      size: 1100,
      creator: [{ did: sameNameOther, name: "Lin", roleName: "Author" }],
    },
  });

  device.seed(city, {
    type: "arc/article",
    key: "v02:v02-essay-1",
    to: city,
    at: at - 48_000,
    body: {
      kind: "article",
      work: "v02-credited-essay",
      title: "Linked V02 Essay",
      lang: "en",
      file: "bafy-v02-essay",
      size: 1150,
      v02: { id: "v02-essay-1", by: oldHex, key: "v02-credited-essay:en", at: at - 48_000 },
    },
  });

  const unit = creatorCatalogueUnit(city, "probe.g1");
  const index = checkUnit(unit, device.records()).resolve(device.ctx.city.now());

  const walkEnId = `zu://${lin}/arc/article/walking-home:en`;
  const walkHantId = `zu://${lin}/arc/article/walking-home:zh-Hant`;
  const walkSource = index.source(walkEnId);
  expect(walkSource).toMatchObject({
    kind: "article",
    workKind: "article",
    photos: expect.arrayContaining([
      expect.objectContaining({ key: recapBlockId(`${lin}~walk-img-0`), cid: "bafy-walk-img-0", type: "image/jpeg", size: 32_100 }),
      expect.objectContaining({ key: recapBlockId(`${lin}~walk-fig-0`), cid: "bafy-walk-fig-0", type: "image/png", size: 18_400 }),
    ]),
  });

  const linEntries = index.profile(lin);
  expect(linEntries.find((e) => e.id === walkEnId)).toMatchObject({ name: "Walking Home", about: "Notes from the ridge.", lang: "en" });
  expect(linEntries.find((e) => e.id === walkHantId)).toMatchObject({ name: "山中歸途", about: "山脊隨筆。", lang: "zh-Hant" });
  expect(linEntries.some((e) => e.id === `zu://${sameNameOther}/arc/article/other-lin-essay:en`)).toBe(false);

  const jointId = `zu://${lin}/arc/article/joint-notes:en`;
  expect(linEntries.find((e) => e.id === jointId)?.creator).toEqual([
    { did: lin, name: "Lin", roleName: "Author" },
    { did: coAuthor, name: "Mei", roleName: "Author" },
  ]);
  expect(index.profile(coAuthor).find((e) => e.id === jointId)?.creator).toEqual([
    { did: lin, name: "Lin", roleName: "Author" },
    { did: coAuthor, name: "Mei", roleName: "Author" },
  ]);

  expect(index.profile(editor).some((e) => e.id === `zu://${publisher}/arc/article/edited-only:en`)).toBe(false);
  expect(index.profile(speaker).some((e) => e.id === `zu://${publisher}/arc/article/speaker-only:en`)).toBe(false);
  expect(index.profile(editor).some((e) => e.id === `zu://${publisher}/arc/article/translator-only:en`)).toBe(false);
  expect(index.profile(publisher)).toEqual([]);

  expect(index.subject(v02StandIn)).toBe(v02Linked);
  expect(index.profile(v02Linked).some((e) => e.id === `zu://${v02Linked}/arc/article/v02-credited-essay:en`)).toBe(true);
  expect(index.profile(v02StandIn).some((e) => e.id === `zu://${v02Linked}/arc/article/v02-credited-essay:en`)).toBe(true);
  device.dispose();
});
