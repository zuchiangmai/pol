import type { ArchiveMaterialItem, Happening, Manuscript } from "@pol/app-kit/kinds";
import { inspectGardenSiteRoutes, recapBlockId } from "@pol/app-kit/kinds";
import { recordCodeMap } from "@pol/contract/routes";
import { Cid, RAW, sha256, toHex, utf8 } from "@pol/zu";
import { describe, expect, test } from "vitest";
import {
  buildCityFeedDocument,
  buildCityLlmsFullTxt,
  buildCityLlmsTxt,
  buildCreatorFeedDocument,
  buildCreatorLlmsTxt,
  buildPublicAgentPages,
} from "../src/aeo.ts";
import { gardenPreview } from "../src/preview.ts";
import {
  type BlockEntry,
  buildPublicSitemapEntries,
  creditedWorksForDids,
  gardenPublicationRoutePreview,
  type PublicIndex,
  publicRoutePreview,
} from "../src/public-preview.ts";
import { renderManuscriptBlocksHtml, resolveWorkCredits, type SeoCityContext } from "../src/seo.ts";

const sha256Hex = (value: string): string => toHex(sha256(utf8(value)));

describe("SEO & AEO direct RASL image rendering", () => {
  const roomPhotoRef = "did:zu:publisher~room-photo";
  const roomPhotoToken = recapBlockId(roomPhotoRef);
  const roomPhotoCid = "bafkreiroomphotocid0000000000000000000000000000000000000000";
  const chartCid = "bafkreichartfigurecid00000000000000000000000000000000000000";
  const inlineDirectCid = "bafkreidirectinlinecid0000000000000000000000000000000000000";
  const manuscriptCid = "bafkreiaaaabbbbccccddddeeeeffffgggghhhhiiiijjjjkkkkllllmmmm";

  const manuscript: Manuscript = {
    title: "Thermal Sleep Mechanisms",
    lead: "Hands and feet release core heat prior to slow-wave sleep.",
    sections: [
      {
        t: 0,
        slide: 0,
        title: " Evening Session ",
        paragraphs: [
          { t: 0, text: "Opening remarks from the roundtable." },
          { t: 5_000, kind: "figure", photo: roomPhotoToken, text: "" },
          {
            t: 10_000,
            kind: "figure",
            cid: chartCid,
            alt: "Core temperature curve across 8 hours",
            text: "Figure 1: Distal vasodilation response.",
          },
          {
            t: 15_000,
            kind: "figure",
            photo: inlineDirectCid,
            text: "Whiteboard sketch",
          },
          {
            t: 20_000,
            kind: "figure",
            slide: 3,
            text: "",
          },
        ],
      },
    ],
  };

  test("Recap bylines only collapse equal resolved identities and never infer speakers", () => {
    const city: SeoCityContext = {
      site: "https://city.example",
      cityName: "Zuzalu",
      cityTagline: "",
      cityAbout: "",
      now: 1_800_000_020_000,
      resolvePerson: () => ({ did: "did:zu:one", handle: "one", name: "Alex" }),
      activeGardens: () => [],
    };
    const missing = { creators: undefined, authorDid: "did:zu:uploader", city };
    expect(resolveWorkCredits({ ...missing, defaultRole: "speaker" })).toEqual([]);
    expect(resolveWorkCredits({ ...missing, defaultRole: "author" })[0]?.roleKind).toEqual("author");
    const speakers = resolveWorkCredits({
      defaultRole: "speaker",
      creators: [
        { name: "Alex", roleName: "Speaker", url: "https://one.example/" },
        { name: "Alex", roleName: "Speaker", url: "https://two.example/" },
        { name: "Alex", did: "did:zu:seat", roleName: "Speaker" },
        { name: "Duplicate", did: "did:zu:one", roleName: "Speaker" },
        { name: "Recorder", roleName: "Editor" },
        { name: "Writer", roleName: "Author" },
        { name: "Unknown" },
      ],
      city,
    });
    expect(speakers.map((c) => c.externalUrl ?? c.handle)).toEqual(["https://one.example/", "https://two.example/", "one"]);
  });

  test("renderManuscriptBlocksHtml renders uncaptioned room photos, direct CIDs, and slide caption fallback", () => {
    const html = renderManuscriptBlocksHtml(manuscript, {
      photoCids: new Map([[roomPhotoToken, roomPhotoCid]]),
    });

    expect(html).toContain(`<figure><img src="/.well-known/rasl/${roomPhotoCid}" alt="" loading="lazy" /></figure>`);
    expect(html).toContain(
      `<figure><img src="/.well-known/rasl/${chartCid}" alt="Core temperature curve across 8 hours" loading="lazy" /><figcaption>Figure 1: Distal vasodilation response.</figcaption></figure>`,
    );
    expect(html).toContain(
      `<figure><img src="/.well-known/rasl/${inlineDirectCid}" alt="Whiteboard sketch" loading="lazy" /><figcaption>Whiteboard sketch</figcaption></figure>`,
    );
    expect(html).toContain("<figure><figcaption>Slide 3</figcaption></figure>");
  });

  test("publicRoutePreview Markdown twin, /llms-full.txt, and Atom/JSON feed emit direct RASL image URLs", async () => {
    const photoItem: ArchiveMaterialItem = {
      id: `arc:${roomPhotoRef}`,
      ref: roomPhotoRef,
      origin: { by: "did:zu:publisher", key: "room-photo", type: "arc/file", blockRef: roomPhotoRef },
      source: "archive",
      kind: "image",
      workKind: "photo",
      title: "Room Photo",
      excerpt: "",
      cid: roomPhotoCid,
      fileCid: roomPhotoCid,
      mime: "image/jpeg",
      fileMime: "image/jpeg",
      size: 42_000,
      tags: [],
      at: 1_800_000_000_000,
    };

    const recapWorkKey = "work:thermal-sleep";
    const recapItem: ArchiveMaterialItem = {
      id: `arc:${recapWorkKey}`,
      ref: recapWorkKey,
      origin: { by: "did:zu:publisher", key: "thermal-sleep:en", type: "arc/article", blockRef: recapWorkKey },
      from: [roomPhotoRef],
      source: "archive",
      kind: "text",
      workKind: "recap",
      title: "Thermal Sleep Mechanisms",
      excerpt: "Hands and feet release core heat prior to slow-wave sleep.",
      fileCid: manuscriptCid,
      fileMime: "application/json",
      size: 1024,
      tags: [],
      at: 1_800_000_010_000,
      creator: [{ did: "did:web:speaker.example", name: "Dr. Sid", roleName: "Speaker" }],
      article: {
        workKey: recapWorkKey,
        kind: "recap",
        pages: 0,
        from: [roomPhotoRef],
        articles: [
          {
            by: "did:zu:publisher",
            key: "thermal-sleep:en",
            at: 1_800_000_010_000,
            lang: "en",
            cid: manuscriptCid,
            size: 1024,
            creator: [{ did: "did:web:speaker.example", name: "Dr. Sid", roleName: "Speaker" }],
          },
        ],
      },
    };

    const recapBlock: BlockEntry = { id: sha256Hex(recapWorkKey), item: recapItem };
    const photoBlock: BlockEntry = { id: sha256Hex(roomPhotoRef), item: photoItem };
    const blocks = [recapBlock, photoBlock];
    const index: PublicIndex = {
      visibleEvents: [],
      eventCodes: new Map(),
      eventChannels: [],
      eventChannelCodes: new Map(),
      topicChannels: [],
      topicChannelCodes: new Map(),
      blocks,
      blockCodes: recordCodeMap(blocks.map((b) => b.id)),
      plazaWorks: [],
      plazaWorkCodes: new Map(),
      materials: [recapItem, photoItem],
      eventByRef: new Map(),
      blockByItemId: new Map(blocks.map((b) => [b.item.id, b])),
      blockByRef: new Map(blocks.map((b) => [b.item.ref, b])),
    };

    const encodedMs = utf8(JSON.stringify({ lang: "en", ...manuscript }));
    const readBlob = async (cid: { toString(): string }) => (cid.toString() === manuscriptCid ? encodedMs : undefined);
    const city: SeoCityContext = {
      site: "https://city.example",
      cityName: "Zuzalu",
      cityTagline: "Community Archive",
      cityAbout: "Public knowledge archive.",
      now: 1_800_000_020_000,
      resolvePerson: (did) => ({ did, handle: "drsid", name: "Dr. Sid" }),
      activeGardens: () => [],
    };

    const preview = await publicRoutePreview(`/archive/b/${recapWorkKey}`, index, readBlob, { city });
    expect(preview?.page.bodyHtml).toContain(`<img src="/.well-known/rasl/${roomPhotoCid}" alt="" loading="lazy" />`);
    expect(preview?.page.bodyHtml).toContain(
      `<img src="/.well-known/rasl/${chartCid}" alt="Core temperature curve across 8 hours" loading="lazy" />`,
    );
    expect(preview?.page.markdown).toContain(`![](https://city.example/.well-known/rasl/${roomPhotoCid})`);
    expect(preview?.page.markdown).toContain(`![Core temperature curve across 8 hours](https://city.example/.well-known/rasl/${chartCid})`);
    expect(preview?.page.markdown).toContain(`![Whiteboard sketch](https://city.example/.well-known/rasl/${inlineDirectCid})`);
    expect(preview?.page.markdown).not.toContain(`photo:${roomPhotoToken}`);

    const llmsFull = await buildCityLlmsFullTxt(index, city, readBlob);
    expect(llmsFull).toContain(`![](https://city.example/.well-known/rasl/${roomPhotoCid})`);
    expect(llmsFull).toContain(`![Core temperature curve across 8 hours](https://city.example/.well-known/rasl/${chartCid})`);
    expect(llmsFull).not.toContain(`photo:${roomPhotoToken}`);

    const feed = await buildCityFeedDocument(index, city, readBlob);
    expect(feed?.items[0]?.contentHtml).toContain(
      `<img src="https://city.example/.well-known/rasl/${roomPhotoCid}" alt="" loading="lazy" />`,
    );

    const en = recapItem.article!.articles[0]!;
    const zh = { ...en, lang: "zh-Hans", creditsCleared: true as const };
    const withdrawn = {
      ...recapItem,
      creditText: "Hidden credits",
      authorDid: "did:zu:publisher",
      article: { ...recapItem.article!, articles: [en, zh] },
    };
    const withWork = (item: ArchiveMaterialItem): PublicIndex => ({
      ...index,
      materials: [item],
      blocks: [{ ...recapBlock, item }],
    });
    const path = "/archive/b/" + recapWorkKey;
    const selected = await publicRoutePreview(path, withWork(withdrawn), readBlob, { city, lang: "zh-Hans" });
    expect(selected?.page.markdown).toContain('language: "zh-Hans"');
    expect(selected?.page.markdown).not.toMatch(/speakers:|Hidden credits|Dr. Sid/);
    expect(selected?.page.bodyHtml).not.toMatch(/Speaker:|Hidden credits|Dr. Sid/);
    const indexCleared = withWork({ ...withdrawn, article: { ...withdrawn.article, articles: [zh] } });
    const clearedDefault = await publicRoutePreview(path, indexCleared, readBlob, { city });
    expect(clearedDefault?.page.markdown).not.toMatch(/speakers:|Hidden credits|Dr. Sid/);
    expect(await buildCityLlmsFullTxt(indexCleared, city, readBlob)).not.toMatch(/Speaker:|Hidden credits|Dr. Sid/);
    expect((await buildCityFeedDocument(indexCleared, city, readBlob))?.items[0]?.authors ?? []).toEqual([]);
    const subjects = new Set(["did:web:speaker.example", "did:zu:publisher"]);
    expect(await creditedWorksForDids(indexCleared, subjects, readBlob)).toEqual([]);
    const creatorFeed = await buildCreatorFeedDocument({
      handle: "drsid",
      dids: subjects,
      authorName: "Dr. Sid",
      bio: "",
      index: indexCleared,
      city,
      readBlob,
    });
    expect(creatorFeed?.items ?? []).toEqual([]);
    expect(await creditedWorksForDids(withWork(withdrawn), subjects, readBlob)).toHaveLength(1);

    const credits = resolveWorkCredits({
      creators: [
        { did: "did:zu:speaker", name: "Dr. Sid", type: "Person", roleName: "Speaker" },
        { name: "ZuChiangMai", type: "Organization", roleName: "Editor" },
        { did: "did:zu:city", roleName: "Editor" },
      ],
      defaultRole: "speaker",
      authorDid: "did:zu:city",
      city: {
        ...city,
        cityDid: "did:zu:city",
        cityName: "Zuzalu ChiangMai",
      },
    });
    expect(credits).toEqual([
      {
        roleKind: "speaker",
        roleLabel: "Speaker",
        displayName: "Dr. Sid",
        handle: "drsid",
        entityType: "Person",
      },
    ]);
  });

  test("G4 canonical consolidation across /archive/b, /plaza/work, /@handle, llms.txt, agent.json, sitemap.xml, and ?scope=articles with 56 newer non-articles", async () => {
    const linDid = "did:zu:linaaaaaaaaaaaaaaaaaaaaa";
    const meiDid = "did:zu:meiaaaaaaaaaaaaaaaaaaaaa";
    const conflictDid = "did:zu:conflictaaaaaaaaaaaaaaaa";
    const recapSpeakerDid = "did:zu:speakeraaaaaaaaaaaaaaaaa";
    const rawCid = (bytes: Uint8Array) => Cid.of(RAW, bytes).toString();
    const photoCid = rawCid(utf8("article-photo-bytes"));
    const enBytes = utf8(
      JSON.stringify({
        lang: "en",
        title: "Walking Home",
        lead: "Evening trail reflections.",
        sections: [
          {
            slide: 0,
            t: 0,
            title: "Valley Path",
            paragraphs: [
              {
                t: 0,
                text: "See archive notes for context.",
                links: [{ start: 4, end: 17, href: "/@lin/articles" }],
              },
              { t: 1, kind: "figure", cid: photoCid, alt: "Mountain ridge", text: "Figure 1: Ridge at dusk." },
            ],
          },
        ],
      }),
    );
    const hansBytes = utf8(
      JSON.stringify({
        lang: "zh-Hans",
        title: "山中归途",
        lead: "傍晚山径随笔。",
        sections: [{ slide: 0, t: 0, paragraphs: [{ t: 0, text: "山谷暮色。" }] }],
      }),
    );
    const hantBytes = utf8(
      JSON.stringify({
        lang: "zh-Hant",
        title: "山中歸途",
        lead: "傍晚山徑隨筆。",
        sections: [{ slide: 0, t: 0, paragraphs: [{ t: 0, text: "山谷暮色。" }] }],
      }),
    );
    const coBytes = utf8(
      JSON.stringify({
        lang: "en",
        title: "Two Voices",
        lead: "Co-authored dialogue.",
        sections: [{ slide: 0, t: 0, paragraphs: [{ t: 0, text: "Shared inquiry." }] }],
      }),
    );
    const conflictBytes = utf8(
      JSON.stringify({
        lang: "en",
        title: "Handcrafted Conflict Essay",
        lead: "Site already has static /articles.html.",
        sections: [{ slide: 0, t: 0, paragraphs: [{ t: 0, text: "Stays on archive canonical." }] }],
      }),
    );
    const recapBytes = utf8(
      JSON.stringify({
        lang: "en",
        title: "Evening Salon Recap",
        lead: "Session summary.",
        sections: [{ slide: 0, t: 0, paragraphs: [{ t: 0, text: "Talk notes." }] }],
      }),
    );
    const enCid = rawCid(enBytes);
    const hansCid = rawCid(hansBytes);
    const hantCid = rawCid(hantBytes);
    const coCid = rawCid(coBytes);
    const conflictCid = rawCid(conflictBytes);
    const recapCid = rawCid(recapBytes);

    const blobsByCid = new Map<string, Uint8Array>([
      [enCid, enBytes],
      [hansCid, hansBytes],
      [hantCid, hantBytes],
      [coCid, coBytes],
      [conflictCid, conflictBytes],
      [recapCid, recapBytes],
    ]);

    const readBlob = async (cid: { toString(): string }) => blobsByCid.get(cid.toString());

    const walkWorkKey = "work:walking-home";
    const walkItem: ArchiveMaterialItem = {
      id: `arc:${walkWorkKey}`,
      ref: walkWorkKey,
      origin: { by: linDid, key: "walking-home:en", type: "arc/article", blockRef: walkWorkKey },
      source: "archive",
      kind: "text",
      workKind: "article",
      title: "Walking Home",
      excerpt: "Evening trail reflections.",
      fileCid: enCid,
      fileMime: "application/json",
      size: enBytes.length,
      tags: [],
      at: 1_700_000_010_000,
      creator: [{ did: linDid, name: "Lin", roleName: "Author" }],
      article: {
        workKey: walkWorkKey,
        kind: "article",
        pages: 0,
        articles: [
          {
            by: linDid,
            key: "walking-home:en",
            at: 1_700_000_010_000,
            title: "Walking Home",
            about: "Evening trail reflections.",
            lang: "en",
            cid: enCid,
            size: enBytes.length,
            creator: [{ did: linDid, name: "Lin", roleName: "Author" }],
          },
          {
            by: linDid,
            key: "walking-home:zh-Hans",
            at: 1_700_000_020_000,
            title: "山中归途",
            about: "傍晚山径随笔。",
            lang: "zh-Hans",
            cid: hansCid,
            size: hansBytes.length,
            creator: [{ did: linDid, name: "Lin", roleName: "Author" }],
          },
          {
            by: linDid,
            key: "walking-home:zh-Hant",
            at: 1_700_000_030_000,
            title: "山中歸途",
            about: "傍晚山徑隨筆。",
            lang: "zh-Hant",
            cid: hantCid,
            size: hantBytes.length,
            creator: [{ did: linDid, name: "Lin", roleName: "Author" }],
          },
        ],
      },
    };

    const coWorkKey = "work:two-voices";
    const coItem: ArchiveMaterialItem = {
      id: `arc:${coWorkKey}`,
      ref: coWorkKey,
      origin: { by: linDid, key: "two-voices:en", type: "arc/article", blockRef: coWorkKey },
      source: "archive",
      kind: "text",
      workKind: "article",
      title: "Two Voices",
      excerpt: "Co-authored dialogue.",
      fileCid: coCid,
      fileMime: "application/json",
      size: coBytes.length,
      tags: [],
      at: 1_700_000_050_000,
      creator: [
        { did: linDid, name: "Lin", roleName: "Author" },
        { did: meiDid, name: "Mei", roleName: "Author" },
      ],
      article: {
        workKey: coWorkKey,
        kind: "article",
        pages: 0,
        articles: [
          {
            by: linDid,
            key: "two-voices:en",
            at: 1_700_000_050_000,
            title: "Two Voices",
            about: "Co-authored dialogue.",
            lang: "en",
            cid: coCid,
            size: coBytes.length,
            creator: [
              { did: linDid, name: "Lin", roleName: "Author" },
              { did: meiDid, name: "Mei", roleName: "Author" },
            ],
          },
        ],
      },
    };

    const conflictWorkKey = "work:conflict-essay";
    const conflictItem: ArchiveMaterialItem = {
      id: `arc:${conflictWorkKey}`,
      ref: conflictWorkKey,
      origin: { by: conflictDid, key: "conflict-essay:en", type: "arc/article", blockRef: conflictWorkKey },
      source: "archive",
      kind: "text",
      workKind: "article",
      title: "Handcrafted Conflict Essay",
      excerpt: "Site already has static /articles.html.",
      fileCid: conflictCid,
      fileMime: "application/json",
      size: conflictBytes.length,
      tags: [],
      at: 1_700_000_060_000,
      creator: [{ did: conflictDid, name: "Conflict Author", roleName: "Author" }],
      article: {
        workKey: conflictWorkKey,
        kind: "article",
        pages: 0,
        articles: [
          {
            by: conflictDid,
            key: "conflict-essay:en",
            at: 1_700_000_060_000,
            title: "Handcrafted Conflict Essay",
            about: "Site already has static /articles.html.",
            lang: "en",
            cid: conflictCid,
            size: conflictBytes.length,
            creator: [{ did: conflictDid, name: "Conflict Author", roleName: "Author" }],
          },
        ],
      },
    };

    const recapItems: ArchiveMaterialItem[] = Array.from({ length: 28 }, (_, idx) => {
      const n = idx + 1;
      const rk = `work:newer-recap-${n}`;
      return {
        id: `arc:${rk}`,
        ref: rk,
        origin: { by: linDid, key: `newer-recap-${n}:en`, type: "arc/article", blockRef: rk },
        source: "archive",
        kind: "text",
        workKind: "recap",
        title: `Newer Salon Recap ${n}`,
        excerpt: `Session summary ${n}.`,
        fileCid: recapCid,
        fileMime: "application/json",
        size: recapBytes.length,
        tags: [],
        at: 1_800_000_000_000 + n * 1000,
        creator: [
          { did: linDid, name: "Lin", roleName: "Speaker" },
          { did: recapSpeakerDid, name: "Speaker Only", roleName: "Speaker" },
        ],
        article: {
          workKey: rk,
          kind: "recap",
          pages: 0,
          articles: [
            {
              by: linDid,
              key: `newer-recap-${n}:en`,
              at: 1_800_000_000_000 + n * 1000,
              title: `Newer Salon Recap ${n}`,
              about: `Session summary ${n}.`,
              lang: "en",
              cid: recapCid,
              size: recapBytes.length,
              creator: [
                { did: linDid, name: "Lin", roleName: "Speaker" },
                { did: recapSpeakerDid, name: "Speaker Only", roleName: "Speaker" },
              ],
            },
          ],
        },
      };
    });

    const visibleEvents: Happening[] = Array.from({ length: 28 }, (_, idx) => {
      const n = idx + 1;
      return {
        ref: `${linDid}~ev-${n}`,
        host: linDid,
        hosts: [linDid],
        key: `ev-${n}`,
        at: 1_800_100_000_000 + n * 1000,
        standing: "on",
        why: undefined,
        joined: [],
        seen: [],
        body: {
          title: `Newer Talk Event ${n}`,
          start: 1_800_100_000_000 + n * 1000,
          end: 1_800_103_600_000 + n * 1000,
          tz: "UTC",
          place: "Hall A",
          about: `Talk ${n} description.`,
        },
      };
    });

    const linSite = inspectGardenSiteRoutes({
      did: linDid,
      handle: "lin",
      index: { kind: "garden" },
    });
    const meiClosedSite = inspectGardenSiteRoutes({
      did: meiDid,
      handle: "mei",
      index: { kind: "garden", off: true },
    });
    const conflictSite = inspectGardenSiteRoutes({
      did: conflictDid,
      handle: "conflict",
      index: { kind: "static", files: { "/index.html": {}, "/articles.html": {} } },
    });
    const speakerSite = inspectGardenSiteRoutes({
      did: recapSpeakerDid,
      handle: "speaker",
      index: { kind: "garden" },
    });

    const resolveGardenSite = (did: string) => {
      if (did === linDid) return linSite;
      if (did === meiDid) return meiClosedSite;
      if (did === conflictDid) return conflictSite;
      if (did === recapSpeakerDid) return speakerSite;
      return undefined;
    };

    const allMaterials = [walkItem, coItem, conflictItem, ...recapItems];
    const blocks: BlockEntry[] = allMaterials.map((item) => ({ id: sha256Hex(item.origin?.blockRef ?? item.ref), item }));
    const plazaWorks = [walkItem, coItem, conflictItem, ...recapItems.slice(0, 1)].map((item) => ({
      id: item.ref,
      blockId: sha256Hex(item.ref),
      item,
    }));

    const index: PublicIndex = {
      visibleEvents,
      eventCodes: recordCodeMap(visibleEvents.map((e) => e.ref)),
      eventChannels: [],
      eventChannelCodes: new Map(),
      topicChannels: [],
      topicChannelCodes: new Map(),
      blocks,
      blockCodes: recordCodeMap(blocks.map((b) => b.id)),
      plazaWorks,
      plazaWorkCodes: recordCodeMap(plazaWorks.map((w) => w.id)),
      materials: allMaterials,
      eventByRef: new Map(visibleEvents.map((e) => [e.ref, e])),
      blockByItemId: new Map(blocks.map((b) => [b.item.id, b])),
      blockByRef: new Map(blocks.map((b) => [b.item.ref, b])),
      resolveGardenSite,
    };

    const city: SeoCityContext = {
      site: "https://city.example",
      cityName: "Zuzalu",
      cityTagline: "Open research city",
      cityAbout: "Community knowledge commons.",
      now: 1_800_200_000_000,
      resolvePerson: (did) => {
        if (did === linDid) return { did, handle: "lin", name: "Lin Studio" };
        if (did === meiDid) return { did, handle: "mei", name: "Mei" };
        if (did === conflictDid) return { did, handle: "conflict", name: "Conflict Author" };
        if (did === recapSpeakerDid) return { did, handle: "speaker", name: "Speaker Only" };
        return { did };
      },
      activeGardens: () => [
        { handle: "lin", did: linDid, name: "Lin Studio", bio: "Notes from the hills.", subpaths: [] },
        { handle: "conflict", did: conflictDid, name: "Conflict Author", bio: "Custom static pages.", subpaths: ["/articles"] },
        { handle: "speaker", did: recapSpeakerDid, name: "Speaker Only", bio: "Talks only.", subpaths: [] },
      ],
      resolveGardenSite,
    };

    const walkCode = sha256Hex(walkWorkKey).slice(0, 10);
    const walkSlug = `walking-home-${walkCode}`;
    const coCode = sha256Hex(coWorkKey).slice(0, 10);
    const coSlug = `two-voices-${coCode}`;
    const conflictCode = sha256Hex(conflictWorkKey).slice(0, 10);
    const conflictSlug = `handcrafted-conflict-essay-${conflictCode}`;
    const recap1Code = sha256Hex("work:newer-recap-1").slice(0, 10);
    const recap1Slug = `evening-salon-recap-${recap1Code}`;

    const gardenArticleDefault = await gardenPublicationRoutePreview(index, readBlob, {
      handle: "lin",
      ownerDids: new Set([linDid]),
      authorName: "Lin Studio",
      slug: walkSlug,
      lang: "en",
      city,
    });
    expect(gardenArticleDefault?.page.canonicalPath).toBe(`/@lin/articles/${walkSlug}`);
    expect(gardenArticleDefault?.page.author).toBe("Lin Studio");
    expect(gardenArticleDefault?.page.article).toBe(true);
    expect(gardenArticleDefault?.page.publishedTime).toBe(new Date(1_700_000_010_000).toISOString());
    expect(gardenArticleDefault?.page.modifiedTime).toBe(new Date(1_700_000_030_000).toISOString());
    expect(gardenArticleDefault?.page.alternates).toEqual([
      { hreflang: "en", path: `/@lin/articles/${walkSlug}` },
      { hreflang: "zh-Hans", path: `/@lin/articles/${walkSlug}?article=zh-Hans` },
      { hreflang: "zh-Hant", path: `/@lin/articles/${walkSlug}?article=zh-Hant` },
      { hreflang: "x-default", path: `/@lin/articles/${walkSlug}` },
    ]);

    const gardenArticleUnpublishedLang = await gardenPublicationRoutePreview(index, readBlob, {
      handle: "lin",
      ownerDids: new Set([linDid]),
      authorName: "Lin Studio",
      slug: walkSlug,
      lang: "fr",
      city,
    });
    expect(gardenArticleUnpublishedLang?.page.canonicalPath).toBe(`/@lin/articles/${walkSlug}`);
    expect(gardenArticleUnpublishedLang?.page.alternates?.some((a) => a.hreflang === "fr")).toBe(false);

    for (const legacyPath of [`/archive/b/${walkSlug}`, `/plaza/work/${walkSlug}`]) {
      const legacyDefault = await publicRoutePreview(legacyPath, index, readBlob, { city, lang: "en" });
      expect(legacyDefault?.page.canonicalPath, legacyPath).toBe(`/@lin/articles/${walkSlug}`);
      expect(legacyDefault?.page.alternates, legacyPath).toEqual([
        { hreflang: "en", path: `/@lin/articles/${walkSlug}` },
        { hreflang: "zh-Hans", path: `/@lin/articles/${walkSlug}?article=zh-Hans` },
        { hreflang: "zh-Hant", path: `/@lin/articles/${walkSlug}?article=zh-Hant` },
        { hreflang: "x-default", path: `/@lin/articles/${walkSlug}` },
      ]);
      expect(legacyDefault?.page.markdownPath, legacyPath).toBe(`/@lin/articles/${walkSlug}.md`);
      expect(legacyDefault?.page.markdown, legacyPath).toContain(`url: "https://city.example/@lin/articles/${walkSlug}"`);
      const articleJsonLd = legacyDefault?.page.jsonLd?.find((n) => n["@type"] === "Article");
      expect(articleJsonLd?.url, legacyPath).toBe(`https://city.example/@lin/articles/${walkSlug}`);

      const legacyHans = await publicRoutePreview(legacyPath, index, readBlob, { city, lang: "zh-Hans" });
      expect(legacyHans?.page.canonicalPath, `${legacyPath} zh-Hans`).toBe(`/@lin/articles/${walkSlug}?article=zh-Hans`);
      expect(legacyHans?.page.title, `${legacyPath} zh-Hans`).toBe("山中归途");
      const hansJsonLd = legacyHans?.page.jsonLd?.find((n) => n["@type"] === "Article");
      expect(hansJsonLd?.url, `${legacyPath} zh-Hans`).toBe(`https://city.example/@lin/articles/${walkSlug}?article=zh-Hans`);

      const legacyHant = await publicRoutePreview(legacyPath, index, readBlob, { city, lang: "zh-Hant" });
      expect(legacyHant?.page.canonicalPath, `${legacyPath} zh-Hant`).toBe(`/@lin/articles/${walkSlug}?article=zh-Hant`);
      expect(legacyHant?.page.title, `${legacyPath} zh-Hant`).toBe("山中歸途");
    }

    const coPreview = await publicRoutePreview(`/archive/b/${coSlug}`, index, readBlob, { city });
    expect(coPreview?.page.canonicalPath).toBe(`/archive/b/${coSlug}`);
    const conflictPreview = await publicRoutePreview(`/archive/b/${conflictSlug}`, index, readBlob, { city });
    expect(conflictPreview?.page.canonicalPath).toBe(`/archive/b/${conflictSlug}`);
    const recapPreview = await publicRoutePreview(`/archive/b/${recap1Slug}`, index, readBlob, { city });
    expect(recapPreview?.page.canonicalPath).toBe(`/archive/b/${recap1Slug}`);

    const linCredited = await creditedWorksForDids(index, new Set([linDid]), readBlob, undefined, city);
    const linHomePreview = await gardenPreview(
      "lin",
      "/",
      { kind: "garden" },
      { name: "Lin Studio", bio: "Notes from the hills." },
      "https://city.example",
      async () => undefined,
      { creditedWorks: linCredited },
    );
    expect(linHomePreview?.page.bodyHtml).toContain(`href="/@lin/articles/${walkSlug}"`);
    expect(linHomePreview?.page.bodyHtml).toContain(`href="/archive/b/${coSlug}"`);
    expect(linHomePreview?.page.bodyHtml).toContain(`href="/archive/b/${recap1Slug}"`);
    expect(linHomePreview?.page.markdown).toContain(`(https://city.example/@lin/articles/${walkSlug}.md)`);
    expect(linHomePreview?.page.markdown).toContain(`(https://city.example/archive/b/${recap1Slug}.md)`);

    const creatorLlms = buildCreatorLlmsTxt({
      handle: "lin",
      authorName: "Lin Studio",
      bio: "Notes from the hills.",
      subpaths: [],
      sameAs: [],
      creditedWorks: linCredited,
      city,
    });
    expect(creatorLlms).toContain(`(https://city.example/@lin/articles/${walkSlug}.md)`);
    expect(creatorLlms).toContain(`(https://city.example/archive/b/${recap1Slug}.md)`);

    const cityLlms = await buildCityLlmsTxt(index, city, readBlob);
    expect(cityLlms).toContain(`(https://city.example/@lin/articles/${walkSlug}.md)`);
    expect(cityLlms).not.toContain(`(https://city.example/archive/b/${walkSlug}.md)`);
    expect(cityLlms).toContain(`(https://city.example/archive/b/${recap1Slug}.md)`);

    const smallIndex: PublicIndex = {
      ...index,
      blocks: blocks.slice(0, 4),
      materials: allMaterials.slice(0, 4),
    };
    const cityLlmsFull = await buildCityLlmsFullTxt(smallIndex, city, readBlob);
    expect(cityLlmsFull).toContain(`URL: https://city.example/@lin/articles/${walkSlug}.md`);
    expect(cityLlmsFull).not.toContain(`URL: https://city.example/archive/b/${walkSlug}.md`);
    expect(cityLlmsFull).toContain(`URL: https://city.example/archive/b/${recap1Slug}.md`);

    const agentPages = await buildPublicAgentPages(index, city, readBlob);
    expect(
      agentPages?.some(
        (p) => p.path === `/@lin/articles/${walkSlug}` && p.markdownUrl === `https://city.example/@lin/articles/${walkSlug}.md`,
      ),
    ).toBe(true);
    expect(agentPages?.some((p) => p.path === `/archive/b/${walkSlug}`)).toBe(false);
    expect(agentPages?.some((p) => p.path === `/archive/b/${recap1Slug}`)).toBe(true);

    const sitemapEntries = await buildPublicSitemapEntries(index, city, readBlob);
    const sitemapPaths = sitemapEntries.map((e) => e.path);
    expect(sitemapPaths).toContain(`/@lin/articles`);
    expect(sitemapPaths).toContain(`/@lin/articles/${walkSlug}`);
    expect(sitemapPaths).toContain(`/@lin/articles/${walkSlug}?article=zh-Hans`);
    expect(sitemapPaths).toContain(`/@lin/articles/${walkSlug}?article=zh-Hant`);
    expect(sitemapPaths).not.toContain(`/archive/b/${walkSlug}`);
    expect(sitemapPaths).not.toContain(`/archive/b/${walkSlug}?article=zh-Hans`);
    expect(sitemapPaths).not.toContain(`/@lin/articles/${walkSlug}?article=fr`);
    expect(sitemapPaths).toContain(`/archive/b/${coSlug}`);
    expect(sitemapPaths).toContain(`/archive/b/${conflictSlug}`);
    expect(sitemapPaths).not.toContain(`/@conflict/articles/${conflictSlug}`);
    expect(sitemapPaths).not.toContain(`/@speaker/articles`);
    expect(sitemapPaths.filter((p) => p === "/@conflict/articles")).toHaveLength(1);

    const combinedFeed = await buildCreatorFeedDocument({
      handle: "lin",
      dids: new Set([linDid]),
      authorName: "Lin Studio",
      bio: "Notes from the hills.",
      index,
      city,
      readBlob,
    });
    expect(combinedFeed?.id).toBe("https://city.example/@lin");
    expect(combinedFeed?.feedXmlUrl).toBe("https://city.example/@lin/feed.xml");
    expect(combinedFeed?.feedJsonUrl).toBe("https://city.example/@lin/feed.json");
    expect(combinedFeed?.items).toHaveLength(50);
    expect(combinedFeed?.items.some((i) => i.tags?.includes("event"))).toBe(true);
    expect(combinedFeed?.items.some((i) => i.tags?.includes("recap"))).toBe(true);

    const articlesFeed = await buildCreatorFeedDocument({
      handle: "lin",
      dids: new Set([linDid]),
      authorName: "Lin Studio",
      bio: "Notes from the hills.",
      scope: "articles",
      index,
      city,
      readBlob,
    });
    expect(articlesFeed?.id).toContain("?scope=articles");
    expect(articlesFeed?.feedXmlUrl).toBe("https://city.example/@lin/feed.xml?scope=articles");
    expect(articlesFeed?.feedJsonUrl).toBe("https://city.example/@lin/feed.json?scope=articles");
    expect(articlesFeed?.items.map((i) => i.title)).toEqual(["Two Voices", "Walking Home"]);
    expect(articlesFeed?.items.some((i) => i.tags?.includes("event") || i.tags?.includes("recap"))).toBe(false);

    const walkFeedEntry = articlesFeed?.items.find((i) => i.title === "Walking Home");
    expect(walkFeedEntry?.url).toBe(`https://city.example/@lin/articles/${walkSlug}`);
    expect(walkFeedEntry?.contentHtml).toContain(`https://city.example/.well-known/rasl/${photoCid}`);
    expect(walkFeedEntry?.contentHtml).toContain(`href="https://city.example/@lin/articles"`);
    expect(walkFeedEntry?.contentHtml).toContain(`href="https://city.example/@lin/articles/${walkSlug}"`);
    expect(walkFeedEntry?.id).not.toContain("did:");
  });
});
