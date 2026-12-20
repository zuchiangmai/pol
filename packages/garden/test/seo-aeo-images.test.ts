import type { ArchiveMaterialItem, Manuscript } from "@pol/app-kit/kinds";
import { recapBlockId } from "@pol/app-kit/kinds";
import { recordCodeMap } from "@pol/contract/routes";
import { sha256, toHex, utf8 } from "@pol/zu";
import { describe, expect, test } from "vitest";
import { buildCityFeedDocument, buildCityLlmsFullTxt } from "../src/aeo.ts";
import { type BlockEntry, type PublicIndex, publicRoutePreview } from "../src/public-preview.ts";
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
});
