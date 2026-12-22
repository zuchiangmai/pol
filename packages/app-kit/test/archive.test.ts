import type { CityView } from "@pol/device";
import { describe, expect, test } from "vitest";
import * as appKit from "../src/index.ts";
import {
  type AppServices,
  archiveArticlesFromHeld,
  archiveDecksFromHeld,
  archiveFilesFromHeld,
  archiveFromHeld,
  archiveMaterialsUnit,
  checkUnit,
  cleanManuscript,
  compileManuscript,
  isManuscript,
  manuscriptMarkdown,
  manuscriptTranslationFields,
  publicationBlocks,
  publicationBody,
  readArchive,
} from "../src/index.ts";

const CITY = "did:zu:city";
const AUTHOR = "did:zu:author";
const COORDINATOR = "did:zu:coordinator";
const RESIDENT = "did:zu:resident";

const city: CityView = {
  did: CITY,
  label: "测试城",
  me: RESIDENT,
  resident: true,
  roles: [],
  residents: [AUTHOR, COORDINATOR, RESIDENT],
  holders: { coordinator: [COORDINATOR], curator: [], inviter: [] },
  loaded: true,
};

interface Row {
  readonly type: string;
  readonly by: string;
  readonly key: string;
  readonly body: Record<string, unknown>;
}

function storeOf(rows: readonly Row[]): AppServices["store"] {
  const query = async (q: { type?: string }) =>
    rows
      .filter((row) => row.type === q.type)
      .map((row, i) => ({
        cid: { toString: () => `cid-${row.type}-${i}` },
        header: { type: row.type, by: row.by, key: row.key, at: 1000 + i, to: CITY },
        body: row.body,
        pending: false,
      }));
  return { query } as unknown as AppServices["store"];
}

const note = (key: string, more: Record<string, unknown> = {}): Row => ({
  type: "arc/item",
  by: AUTHOR,
  key,
  body: { kind: "note", title: key, ...more },
});
const mark = (by: string, item: string, to: string): Row => ({ type: "arc/mark", by, key: `${AUTHOR}~${item}`, body: { to } });

test("an item is read unless its author or a coordinator put it away", async () => {
  const read = await readArchive(
    storeOf([
      note("open"),
      note("hidden-by-author"),
      note("dropped-by-coordinator"),
      note("kept-to-author"),
      note("marked-by-a-resident"),
      note("opened-again"),
      note("private", { private: true }),
      mark(AUTHOR, "hidden-by-author", "hide"),
      mark(COORDINATOR, "dropped-by-coordinator", "drop"),
      mark(AUTHOR, "kept-to-author", "mine"),
      mark(RESIDENT, "marked-by-a-resident", "hide"),
      mark(AUTHOR, "opened-again", "open"),
    ]),
    city,
  );
  expect(read.map((item) => item.key).sort()).toEqual(["marked-by-a-resident", "open", "opened-again"]);
});

test("a coordinator cannot make another person's item theirs alone", async () => {
  const read = await readArchive(storeOf([note("a"), mark(COORDINATOR, "a", "mine")]), city);
  expect(read.map((item) => item.key)).toEqual(["a"]);
});

test("archive folds resolve sharer.by did:seat stand-ins once city.seatDids settles", async () => {
  const seatDid = "did:seat:visa-arc-1";
  const settledAuthor = "did:zu:settled-sharer";
  const settledCity: CityView = {
    ...city,
    residents: [...city.residents, settledAuthor],
    seatDids: { [seatDid]: settledAuthor },
  };
  const read = await readArchive(storeOf([note("shared-note", { sharer: { by: seatDid } })]), settledCity);
  expect(read[0]?.body.sharer?.by).toBe(settledAuthor);

  const held = [
    {
      cid: { toString: () => "cid-arc-item" },
      header: { type: "arc/item", by: AUTHOR, key: "i1", at: 1000, to: CITY },
      body: { kind: "note", title: "Seated Note", sharer: { by: seatDid } },
      pending: false,
    },
    {
      cid: { toString: () => "cid-arc-file" },
      header: { type: "arc/file", by: AUTHOR, key: "f1", at: 1001, to: CITY },
      body: { kind: "image", title: "Seated File", file: { cid: "bafy-f1", type: "image/png", size: 100 }, sharer: { by: seatDid } },
      pending: false,
    },
    {
      cid: { toString: () => "cid-arc-deck" },
      header: { type: "arc/deck", by: AUTHOR, key: "d1", at: 1002, to: CITY },
      body: {
        title: "Seated Deck",
        pages: 1,
        files: [{ cid: "bafy-d1", type: "image/png", size: 100 }],
        sharer: { by: seatDid },
      },
      pending: false,
    },
  ] as unknown as Parameters<typeof archiveFromHeld>[0];

  expect(archiveFromHeld(held, settledCity)[0]?.body.sharer?.by).toBe(settledAuthor);
  expect(archiveFilesFromHeld(held, settledCity)[0]?.body.sharer?.by).toBe(settledAuthor);
  expect(archiveDecksFromHeld(held, settledCity)[0]?.body.sharer?.by).toBe(settledAuthor);
});

test("archiveArticlesFromHeld drops orphan and deleted legacy deck: recaps while keeping standalone work: recaps independent", () => {
  const held = [
    {
      cid: { toString: () => "cid-deck-live" },
      header: { type: "arc/deck", by: AUTHOR, key: "deck-live", at: 1000, to: CITY },
      body: { title: "Live Deck", pages: 3, files: [{ cid: "bafy-live", type: "application/pdf", size: 100 }] },
      pending: false,
    },
    {
      cid: { toString: () => "cid-deck-dropped" },
      header: { type: "arc/deck", by: AUTHOR, key: "deck-dropped", at: 1001, to: CITY },
      body: { title: "Dropped Deck", pages: 3, files: [{ cid: "bafy-drop", type: "application/pdf", size: 100 }] },
      pending: false,
    },
    {
      cid: { toString: () => "cid-deck-hidden" },
      header: { type: "arc/deck", by: AUTHOR, key: "deck-hidden", at: 1002, to: CITY },
      body: { title: "Hidden Deck", pages: 3, files: [{ cid: "bafy-hide", type: "application/pdf", size: 100 }] },
      pending: false,
    },
    {
      cid: { toString: () => "cid-deck-reopened-recap" },
      header: { type: "arc/deck", by: AUTHOR, key: "deck-hidden-recap-open", at: 1003, to: CITY },
      body: { title: "Hidden Deck With Open Recap", pages: 3, files: [{ cid: "bafy-hide-open", type: "application/pdf", size: 100 }] },
      pending: false,
    },
    {
      cid: { toString: () => "cid-art-live" },
      header: { type: "arc/article", by: RESIDENT, key: "art-live", at: 1010, to: CITY },
      body: { deck: `${AUTHOR}~deck-live`, lang: "en", file: "bafy-art-live", size: 120 },
      pending: false,
    },
    {
      cid: { toString: () => "cid-art-tombstoned" },
      header: { type: "arc/article", by: RESIDENT, key: "art-orphan", at: 1011, to: CITY },
      body: { deck: `${AUTHOR}~deck-tombstoned`, lang: "en", file: "bafy-art-orphan", size: 120 },
      pending: false,
    },
    {
      cid: { toString: () => "cid-art-dropped" },
      header: { type: "arc/article", by: RESIDENT, key: "art-dropped", at: 1012, to: CITY },
      body: { deck: `${AUTHOR}~deck-dropped`, lang: "en", file: "bafy-art-dropped", size: 120 },
      pending: false,
    },
    {
      cid: { toString: () => "cid-art-hidden" },
      header: { type: "arc/article", by: RESIDENT, key: "art-hidden", at: 1013, to: CITY },
      body: { deck: `${AUTHOR}~deck-hidden`, lang: "en", file: "bafy-art-hidden", size: 120 },
      pending: false,
    },
    {
      cid: { toString: () => "cid-art-hidden-open" },
      header: { type: "arc/article", by: RESIDENT, key: "art-hidden-open", at: 1014, to: CITY },
      body: { deck: `${AUTHOR}~deck-hidden-recap-open`, lang: "en", file: "bafy-art-hidden-open", size: 120 },
      pending: false,
    },
    {
      cid: { toString: () => "cid-art-work-indep" },
      header: { type: "arc/article", by: RESIDENT, key: "recap-standalone:en", at: 1015, to: CITY },
      body: {
        kind: "recap",
        work: "recap-standalone",
        deck: `${AUTHOR}~deck-dropped`,
        title: "Standalone Work Recap",
        lang: "en",
        file: "bafy-art-work",
        size: 200,
      },
      pending: false,
    },
    {
      cid: { toString: () => "cid-mark-drop" },
      header: { type: "arc/mark", by: AUTHOR, key: `${AUTHOR}~deck-dropped`, at: 1020, to: CITY },
      body: { to: "drop" },
      pending: false,
    },
    {
      cid: { toString: () => "cid-mark-drop-old-open" },
      header: { type: "arc/mark", by: RESIDENT, key: `deck:${AUTHOR}~deck-dropped`, at: 1018, to: CITY },
      body: { to: "open" },
      pending: false,
    },
    {
      cid: { toString: () => "cid-mark-hide" },
      header: { type: "arc/mark", by: AUTHOR, key: `${AUTHOR}~deck-hidden`, at: 1021, to: CITY },
      body: { to: "hide" },
      pending: false,
    },
    {
      cid: { toString: () => "cid-mark-hide-2" },
      header: { type: "arc/mark", by: AUTHOR, key: `${AUTHOR}~deck-hidden-recap-open`, at: 1022, to: CITY },
      body: { to: "hide" },
      pending: false,
    },
    {
      cid: { toString: () => "cid-mark-open-recap" },
      header: { type: "arc/mark", by: AUTHOR, key: `deck:${AUTHOR}~deck-hidden-recap-open`, at: 1025, to: CITY },
      body: { to: "open" },
      pending: false,
    },
  ] as unknown as Parameters<typeof archiveArticlesFromHeld>[0];

  expect(
    archiveArticlesFromHeld(held, city)
      .map((a) => a.key)
      .sort(),
  ).toEqual(["art-hidden-open", "art-live", "recap-standalone:en"]);
});

describe("G1 manuscript links, untitled slide-0 articles, visibility matrix, and primary URL resolution", () => {
  test("ManuscriptPara.links round-trips across cleanManuscript, Markdown, HTML publicationBlocks, and translation fields, and isManuscript accepts slide-0 untitled sections", () => {
    const raw = cleanManuscript({
      title: "  Walking   Home  ",
      lead: "A walk along the mountain trail.",
      sections: [
        {
          slide: 0,
          t: 0,
          paragraphs: [
            {
              t: 0,
              text: "  Read   the  earlier   notes  and  visit  Ghost   Solo  or  drop   bad  links. ",
              marks: [[14, 30]],
              links: [
                { start: 14, end: 30, href: "/@lin/articles/earlier-notes-7a3c812fd0" },
                { start: 43, end: 55, href: "https://solo.ghost.io/getting-started_(guide)" },
                { start: 68, end: 71, href: "javascript:alert(1)" },
                { start: 74, end: 79, href: "//evil.example/x" },
              ],
            },
          ],
        },
      ],
    });
    expect(raw).toBeDefined();
    if (!raw) return;

    expect(isManuscript(raw)).toBe(true);
    const untitledDeckTranscript = cleanManuscript({
      title: "Talk Transcript",
      sections: [{ slide: 1, t: 0, paragraphs: [{ t: 0, text: "Slide one transcript." }] }],
    });
    expect(untitledDeckTranscript).toBeDefined();
    if (untitledDeckTranscript) expect(isManuscript(untitledDeckTranscript)).toBe(false);

    const para = raw.sections[0]?.paragraphs[0] as Record<string, unknown> | undefined;
    expect(para?.text).toBe("Read the earlier notes and visit Ghost Solo or drop bad links.");
    expect(para?.marks).toEqual([[9, 22]]);
    expect(para?.links).toEqual([
      { start: 9, end: 22, href: "/@lin/articles/earlier-notes-7a3c812fd0" },
      { start: 33, end: 43, href: "https://solo.ghost.io/getting-started_(guide)" },
    ]);

    const md = manuscriptMarkdown(raw);
    const roundTripped = compileManuscript(md);
    expect(roundTripped).toEqual(raw);

    const blocks = publicationBlocks(raw);
    expect(blocks[0]?.html).toBe(
      'Read the <a href="/@lin/articles/earlier-notes-7a3c812fd0"><strong>earlier notes</strong></a> and visit <a href="https://solo.ghost.io/getting-started_(guide)">Ghost Solo</a> or drop bad links.',
    );
    expect(publicationBody(raw)).toContain("[**earlier notes**](/@lin/articles/earlier-notes-7a3c812fd0)");
    expect(publicationBody(raw)).toContain("[Ghost Solo](https://solo.ghost.io/getting-started_(guide))");

    const tf = manuscriptTranslationFields(raw);
    const translatedMap = new Map<number, string>();
    for (const line of tf.lines) {
      if (line.text.includes("earlier notes")) {
        translatedMap.set(
          line.t,
          "阅读[**早期笔记**](/@lin/articles/earlier-notes-7a3c812fd0)并访问[Ghost Solo](https://solo.ghost.io/getting-started_(guide))。",
        );
      } else {
        translatedMap.set(line.t, `译：${line.text}`);
      }
    }
    const translated = tf.build(translatedMap);
    const trPara = translated.sections[0]?.paragraphs[0] as Record<string, unknown> | undefined;
    expect(trPara?.text).toBe("阅读早期笔记并访问Ghost Solo。");
    expect(trPara?.marks).toEqual([[2, 6]]);
    expect(trPara?.links).toEqual([
      { start: 2, end: 6, href: "/@lin/articles/earlier-notes-7a3c812fd0" },
      { start: 9, end: 19, href: "https://solo.ghost.io/getting-started_(guide)" },
    ]);
  });

  test("public-articles resolves eligibility, attribution matrix, CJK/edited slugs, site conflict fallbacks, and withdraw/reopen visibility", () => {
    const api = appKit as Record<string, unknown>;
    const resolvePublicOriginalArticles = api.resolvePublicOriginalArticles as (
      items: readonly unknown[],
      options?: Record<string, unknown>,
    ) => Array<Record<string, unknown>>;
    const resolvePublicOriginalArticleSlug = api.resolvePublicOriginalArticleSlug as (
      param: string,
      articles: readonly Record<string, unknown>[],
    ) => Record<string, unknown> | undefined;
    const inspectGardenSiteRoutes = api.inspectGardenSiteRoutes as (input: Record<string, unknown>) => Record<string, unknown>;

    expect(typeof resolvePublicOriginalArticles).toBe("function");
    expect(typeof resolvePublicOriginalArticleSlug).toBe("function");
    expect(typeof inspectGardenSiteRoutes).toBe("function");

    const G1_CITY = "did:web:city.example";
    const G1_COORDINATOR = "did:web:coordinator.example";
    const LIN = "did:web:lin.example";
    const MEI = "did:web:mei.example";
    const EDITOR = "did:web:editor.example";
    const SPEAKER = "did:web:speaker.example";
    const GUEST = "did:web:guest.example";
    const CURATOR = "did:web:curator.example";
    const SEAT = "did:seat:bafyreiaukcick4csgzcof2dkniykspgpkjct43bn2grkhwlxas7z5rguvq";
    const CLAIMANT = "did:web:seat-owner.example";

    const g1City: CityView = {
      did: G1_CITY,
      label: "Zuzalu",
      me: undefined,
      resident: false,
      roles: [],
      residents: [LIN, MEI, EDITOR, SPEAKER, CLAIMANT],
      holders: { coordinator: [G1_COORDINATOR], curator: [CURATOR], inviter: [] },
      seatDids: { [SEAT]: CLAIMANT },
      loaded: true,
    };

    let seq = 0;
    const rec = (type: string, by: string, key: string, body: Record<string, unknown>, extra?: { at?: number; pending?: boolean }) => ({
      cid: { toString: () => `bafyreia${String(++seq).padStart(50, "a")}`, compare: () => 0 },
      header: { type, by, key, at: extra?.at ?? 10_000 + seq, to: G1_CITY },
      body,
      pending: extra?.pending === true,
    });

    const records = [
      rec("arc/article", LIN, "walk:en", {
        kind: "article",
        work: "walk",
        title: "Walking Home",
        about: "English excerpt",
        lang: "en",
        file: "bafy-walk-en",
        size: 500,
        creator: [{ did: LIN, name: "Lin", roleName: "Author" }],
      }),
      rec("arc/article", LIN, "walk:zh-Hans", {
        kind: "article",
        work: "walk",
        title: "山中归途",
        about: "简中摘要",
        lang: "zh-Hans",
        file: "bafy-walk-hans",
        size: 520,
        creator: [{ did: LIN, name: "Lin", roleName: "Author" }],
      }),
      rec("arc/article", LIN, "walk:zh-Hant", {
        kind: "article",
        work: "walk",
        title: "山中歸途",
        about: "繁中摘要",
        lang: "zh-Hant",
        file: "bafy-walk-hant",
        size: 530,
        creator: [{ did: LIN, name: "Lin", roleName: "Author" }],
      }),
      rec("arc/article", LIN, "cjk:zh-Hans", {
        kind: "article",
        work: "cjk",
        title: "山中来信",
        about: "纯中文",
        lang: "zh-Hans",
        file: "bafy-cjk",
        size: 400,
        creator: [{ did: LIN, name: "Lin", roleName: "Author" }],
      }),
      rec("arc/article", CLAIMANT, "seated:en", {
        kind: "article",
        work: "seated",
        title: "Claimed Seat Essay",
        about: "Written via seat",
        lang: "en",
        file: "bafy-seat",
        size: 410,
        creator: [{ did: SEAT, name: "Claimant", roleName: "Author" }],
      }),
      rec("arc/article", G1_COORDINATOR, "coord-seated:en", {
        kind: "article",
        work: "coord-seated",
        title: "Coordinator Uploaded Seat Essay",
        about: "Uploaded on behalf of seat",
        lang: "en",
        file: "bafy-coord-seat",
        size: 415,
        creator: [{ did: SEAT, name: "Claimant", roleName: "Author" }],
      }),
      rec("arc/article", LIN, "coauth:en", {
        kind: "article",
        work: "coauth",
        title: "Coauthored Piece",
        lang: "en",
        file: "bafy-coauth",
        size: 450,
        creator: [
          { did: LIN, name: "Lin", roleName: "Author" },
          { did: MEI, name: "Mei", roleName: "Author" },
        ],
      }),
      rec("arc/article", LIN, "hidden-work:en", {
        kind: "article",
        work: "hidden-work",
        title: "Withdrawn Essay",
        lang: "en",
        file: "bafy-hidden",
        size: 400,
        creator: [{ did: LIN, name: "Lin", roleName: "Author" }],
      }),
      rec("arc/mark", LIN, "work:hidden-work", { to: "hide" }, { at: 20_000 }),
      rec("arc/article", LIN, "reopened-work:en", {
        kind: "article",
        work: "reopened-work",
        title: "Reopened Essay",
        lang: "en",
        file: "bafy-reopened",
        size: 400,
        creator: [{ did: LIN, name: "Lin", roleName: "Author" }],
      }),
      rec("arc/mark", LIN, `${LIN}~reopened-work:en`, { to: "hide" }, { at: 20_100 }),
      rec("arc/mark", LIN, "work:reopened-work", { to: "open" }, { at: 20_200 }),
      rec(
        "arc/article",
        LIN,
        "pending-work:en",
        {
          kind: "article",
          work: "pending-work",
          title: "Pending Essay",
          lang: "en",
          file: "bafy-pending",
          size: 400,
          creator: [{ did: LIN, roleName: "Author" }],
        },
        { pending: true },
      ),
      rec("arc/article", LIN, "private-work:en", {
        kind: "article",
        work: "private-work",
        title: "Private Essay",
        private: true,
        lang: "en",
        file: "bafy-private",
        size: 400,
        creator: [{ did: LIN, roleName: "Author" }],
      }),
      rec("arc/article", GUEST, "guest-work:en", {
        kind: "article",
        work: "guest-work",
        title: "Unapproved Guest Essay",
        lang: "en",
        file: "bafy-guest",
        size: 400,
        creator: [{ did: GUEST, roleName: "Author" }],
      }),
      rec("arc/article", LIN, "unreadable-work:en", {
        kind: "article",
        work: "unreadable-work",
        title: "Unreadable Essay",
        lang: "en",
        file: "bafy-missing-blob",
        size: 400,
        creator: [{ did: LIN, roleName: "Author" }],
      }),
      rec("arc/article", LIN, "recap-item:en", {
        kind: "recap",
        work: "recap-item",
        title: "Talk Recap",
        lang: "en",
        file: "bafy-recap",
        size: 400,
        creator: [{ did: SPEAKER, roleName: "Speaker" }],
      }),
      rec("arc/item", LIN, "raw-text", { kind: "text", title: "Raw Text", text: "Hello" }),
      rec("arc/file", LIN, "raw-pdf", {
        kind: "file",
        title: "Slides PDF",
        file: { cid: "bafy-pdf", type: "application/pdf", size: 900 },
      }),
    ] as unknown as Parameters<typeof archiveArticlesFromHeld>[0];

    const unit = archiveMaterialsUnit(G1_CITY, "g1.matrix", true);
    const { archiveMaterials } = checkUnit(unit, records).resolve(g1City, undefined, { publicOnly: true });

    const activeLinSite = inspectGardenSiteRoutes({
      did: LIN,
      handle: "lin",
      index: { kind: "static", files: { "/index.html": { hash: "h", mime: "text/html", size: 10 } } },
    });
    const activeClaimantSite = inspectGardenSiteRoutes({
      did: CLAIMANT,
      handle: "claimant",
      index: { kind: "garden", root: "home", pages: ["home"] },
    });

    const resolved = resolvePublicOriginalArticles(archiveMaterials, {
      city: g1City,
      siteOfDid: (did: string) => (did === LIN ? activeLinSite : did === CLAIMANT ? activeClaimantSite : undefined),
      isReadableBlob: (cid: string) => cid !== "bafy-missing-blob",
    });

    expect(resolved.map((r) => r.workRef).sort()).toEqual([
      "work:cjk",
      "work:coauth",
      "work:coord-seated",
      "work:reopened-work",
      "work:seated",
      "work:walk",
    ]);

    const walk = resolved.find((r) => r.workRef === "work:walk");
    expect(walk?.primaryHandle).toBe("lin");
    expect(walk?.gardenSlug).toBe("walking-home");
    expect(walk?.primaryPath).toBe("/@lin/walking-home");
    expect(String(walk?.archivePath)).toMatch(/^\/archive\/b\/walking-home-[0-9a-f]{10,}$/);
    const editions = (walk?.editions ?? []) as Array<Record<string, unknown>>;
    expect(editions.map((e) => [e.lang, e.primaryPath])).toEqual([
      ["en", "/@lin/walking-home"],
      ["zh-Hans", "/@lin/walking-home?article=zh-Hans"],
      ["zh-Hant", "/@lin/walking-home?article=zh-Hant"],
    ]);

    const cjk = resolved.find((r) => r.workRef === "work:cjk");
    expect(String(cjk?.articleSlug)).toMatch(/^[0-9a-f]{10,}$/);
    expect(cjk?.gardenSlug).toBe("shan-zhong-lai-xin");
    expect(cjk?.primaryPath).toBe("/@lin/shan-zhong-lai-xin");

    const oldSlug = String(walk?.articleSlug);
    expect(resolvePublicOriginalArticleSlug("walking-home", resolved)?.workRef).toBe("work:walk");
    expect(resolvePublicOriginalArticleSlug(oldSlug, resolved)?.workRef).toBe("work:walk");
    expect(resolvePublicOriginalArticleSlug(`renamed-title-${String(walk?.shortCode)}`, resolved)?.workRef).toBe("work:walk");

    const seated = resolved.find((r) => r.workRef === "work:seated");
    expect(seated?.authorDids).toEqual([CLAIMANT]);
    expect(seated?.primaryHandle).toBe("claimant");
    expect(seated?.primaryPath).toBe("/@claimant/claimed-seat-essay");

    const coordSeated = resolved.find((r) => r.workRef === "work:coord-seated");
    expect(coordSeated?.authorDids).toEqual([CLAIMANT]);
    expect(coordSeated?.primaryHandle).toBeUndefined();
    expect(coordSeated?.primaryPath).toBe(coordSeated?.archivePath);

    const coauth = resolved.find((r) => r.workRef === "work:coauth");
    expect(coauth?.authorDids).toEqual([LIN, MEI]);
    expect(coauth?.primaryHandle).toBeUndefined();
    expect(coauth?.primaryPath).toBe(coauth?.archivePath);

    for (const closedOrHiddenSite of [
      inspectGardenSiteRoutes({ did: LIN, handle: "lin", index: { kind: "garden", off: true } }),
      undefined,
      inspectGardenSiteRoutes({
        did: LIN,
        handle: "lin",
        index: { kind: "garden", pages: ["home"] },
        works: [{ workRef: "work:walk", hidden: true }],
      }),
    ]) {
      const afterClosed = resolvePublicOriginalArticles(archiveMaterials, {
        city: g1City,
        siteOfDid: (did: string) => (did === LIN ? closedOrHiddenSite : undefined),
        isReadableBlob: (cid: string) => cid !== "bafy-missing-blob",
      });
      const fallbackWalk = afterClosed.find((r) => r.workRef === "work:walk");
      expect(fallbackWalk?.primaryHandle).toBeUndefined();
      expect(fallbackWalk?.primaryPath).toBe(fallbackWalk?.archivePath);
      expect(afterClosed.some((r) => r.workRef === "work:hidden-work")).toBe(false);
    }

    for (const reservedSlugSite of [
      inspectGardenSiteRoutes({ did: LIN, handle: "lin", index: { kind: "static", files: { "/walking-home/index.html": {} } } }),
      inspectGardenSiteRoutes({ did: LIN, handle: "lin", index: { kind: "garden", pages: ["home", "walking-home"] } }),
      inspectGardenSiteRoutes({
        did: LIN,
        handle: "lin",
        index: { kind: "garden", pages: ["home"] },
        curations: [{ key: "s1", title: "Walking Home", enabled: true }],
      }),
    ]) {
      const afterCollision = resolvePublicOriginalArticles(archiveMaterials, {
        city: g1City,
        siteOfDid: (did: string) => (did === LIN ? reservedSlugSite : undefined),
        isReadableBlob: (cid: string) => cid !== "bafy-missing-blob",
      });
      const collidedWalk = afterCollision.find((r) => r.workRef === "work:walk");
      expect(collidedWalk?.primaryHandle).toBe("lin");
      expect(collidedWalk?.primaryPath).toBe("/@lin/walking-home-2");
    }

    const panelRecords = [
      rec("arc/article", G1_CITY, "panel-recap:zh-Hans", {
        kind: "recap",
        work: "panel-recap",
        title: "圆桌讨论",
        lang: "zh-Hans",
        file: "bafy-panel-zh",
        size: 420,
        creator: [
          { did: LIN, name: "Lin", roleName: "Speaker" },
          { did: SEAT, name: "Claimant", roleName: "Speaker" },
        ],
      }),
      rec("arc/article", G1_CITY, "panel-recap:en", {
        kind: "recap",
        work: "panel-recap",
        title: "Panel Discussion",
        lang: "en",
        file: "bafy-panel-en",
        size: 410,
        agent: [{ name: "Venue", roleName: "Translating" }],
      }),
    ] as unknown as Parameters<typeof archiveArticlesFromHeld>[0];
    const panelMats = checkUnit(unit, panelRecords).resolve(g1City, undefined, { publicOnly: true }).archiveMaterials;
    const panelItem = panelMats.find((m) => m.ref === "work:panel-recap");
    expect(panelItem?.creator).toEqual([
      { did: LIN, name: "Lin", roleName: "Speaker" },
      { did: CLAIMANT, name: "Claimant", roleName: "Speaker" },
    ]);
    expect(panelItem?.article?.articles.every((ed) => ed.creator?.length === 2)).toBe(true);

    const updatedRecords = [
      ...panelRecords,
      rec(
        "arc/sharer",
        G1_COORDINATOR,
        appKit.archiveCreatorKey("work:panel-recap"),
        {
          credits: {
            creator: [
              { did: LIN, name: "Lin", roleName: "Speaker" },
              { did: MEI, name: "Mei", roleName: "Speaker" },
            ],
          },
        },
        { at: 30_000 },
      ),
    ] as unknown as Parameters<typeof archiveArticlesFromHeld>[0];
    const updatedMats = checkUnit(unit, updatedRecords).resolve(g1City, undefined, { publicOnly: true }).archiveMaterials;
    const updatedPanel = updatedMats.find((m) => m.ref === "work:panel-recap");
    expect(updatedPanel?.creator?.map((c) => c.did)).toEqual([LIN, MEI]);
    expect(updatedPanel?.article?.articles.map((ed) => ed.creator?.map((c) => c.did))).toEqual([
      [LIN, MEI],
      [LIN, MEI],
    ]);
  });
});
