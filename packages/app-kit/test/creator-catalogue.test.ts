import { expect, test } from "vitest";
import { type AppContext, checkUnit, creatorCatalogueUnit, PAGE_SERVICES } from "../src/index.ts";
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

test("a post can credit one person and cover someone else's talk or work without giving either role to the uploader", () => {
  const { device, unit, claimed, view } = example();
  const folded = checkUnit(unit, device.records());
  const index = folded.resolve(claimed);
  expect(index.people).toEqual([speaker, seat, editor].sort());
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
  expect(index.profile(host)).toEqual([]);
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
