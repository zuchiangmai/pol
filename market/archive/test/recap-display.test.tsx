// @vitest-environment happy-dom

import { start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { type Framed, framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { articleBytes } from "../src/article.ts";
import * as client from "../src/client/index.ts";
import { articleHtml } from "../src/client/lib/edited.ts";
import { ManuscriptText } from "../src/client/manuscript.tsx";
import { idOf } from "../src/fold.ts";
import * as archiveApp from "../src/index.ts";
import type { ArchiveModel } from "../src/model.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const UPLOADER = "did:zu:uploader";
const EDITOR = "did:zu:editor";
const COORD = "did:zu:coord";
const NOW = Date.UTC(2026, 11, 20, 12);

vi.hoisted(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

let root: Context | undefined;
let frame: Framed | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await root?.fiber.dispose();
  root = undefined;
  document.body.replaceChildren();
});

async function mountClient(model: ArchiveModel, langs: readonly string[] = ["zh-Hans"]) {
  await applyLanguages([...langs]);
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  frame = await framed(root);
  await root.use(client);
  await root.use(guarded({ apply: (c: Context) => void c.provide("model.archive", model) }, "archive"));
  await vi.waitFor(() => expect(root !== undefined && hasMainEntry(root, "archive")).toBe(true));
  return frame.box;
}

test("orphan and dropped legacy deck: recaps never create blank ghost cards, while standalone work: recaps stay visible", async () => {
  const device = start(archiveApp, {
    city: CITY,
    me: EDITOR,
    residents: [HOST, UPLOADER, EDITOR, COORD],
    now: NOW,
  });
  device.office("coordinator", [COORD]);

  const evRef = `${HOST}~ev-longevity`;
  device.seed(HOST, {
    type: "ev/event",
    key: "ev-longevity",
    to: CITY,
    at: NOW - 100_000,
    body: { title: "Longevity Forum", about: "", start: NOW - 90_000, end: NOW - 50_000, place: "Main Hall", tz: "UTC" },
  });
  device.seed(COORD, { type: "ev/review", key: evRef, to: CITY, at: NOW - 95_000, body: { ok: true } });

  const droppedDeckRef = `${UPLOADER}~dropped-deck`;
  const hiddenDeckRef = `${UPLOADER}~hidden-deck`;
  for (const [key, title] of [
    ["dropped-deck", "Dropped_PPT_Deck"],
    ["hidden-deck", "Hidden_PPT_Deck"],
  ] as const) {
    device.seed(UPLOADER, {
      type: "arc/deck",
      key,
      to: CITY,
      at: NOW - 80_000,
      body: {
        event: evRef,
        title,
        pages: 10,
        files: [{ cid: `bafy-${key}`, type: "application/pdf", size: 1024, name: `${key}.pdf` }],
      },
    });
  }

  const ms = await device.ctx.files.put(
    articleBytes("en", {
      title: "Should Not Surface When Dead",
      lead: "Dead recap lead.",
      sections: [{ t: 0, slide: 1, paragraphs: [{ t: 0, text: "Body." }] }],
    }),
    "application/json",
  );

  device.seed(EDITOR, {
    type: "arc/article",
    key: "orphan-tombstoned-en",
    to: CITY,
    at: NOW - 70_000,
    body: { deck: `${UPLOADER}~tombstoned-deck`, lang: "en", file: ms.cid, size: ms.size },
  });
  device.seed(EDITOR, {
    type: "arc/article",
    key: "orphan-dropped-en",
    to: CITY,
    at: NOW - 69_000,
    body: { deck: droppedDeckRef, lang: "en", file: ms.cid, size: ms.size },
  });
  device.seed(EDITOR, {
    type: "arc/article",
    key: "orphan-hidden-en",
    to: CITY,
    at: NOW - 68_000,
    body: { deck: hiddenDeckRef, lang: "en", file: ms.cid, size: ms.size },
  });
  device.seed(UPLOADER, { type: "arc/mark", key: droppedDeckRef, to: CITY, at: NOW - 60_000, body: { to: "drop" } });
  device.seed(UPLOADER, { type: "arc/mark", key: hiddenDeckRef, to: CITY, at: NOW - 59_000, body: { to: "hide" } });

  const liveWork = await device.ctx.files.put(
    articleBytes("en", {
      title: "Independent Work Recap",
      lead: "Stays alive independently.",
      sections: [{ t: 0, slide: 1, paragraphs: [{ t: 0, text: "Independent prose." }] }],
    }),
    "application/json",
  );
  device.seed(EDITOR, {
    type: "arc/article",
    key: "recap-live:en",
    to: CITY,
    at: NOW - 55_000,
    body: {
      kind: "recap",
      work: "recap-live",
      event: evRef,
      lang: "en",
      file: liveWork.cid,
      size: liveWork.size,
      blob: liveWork.ref,
    },
  });

  await device.settle();
  const model = device.model<ArchiveModel>("archive");
  const snap = model.sources.archive.getSnapshot();

  expect(snap.blocks.get(idOf(`deck:${UPLOADER}~tombstoned-deck`))).toBeUndefined();
  expect(snap.blocks.get(idOf(`deck:${droppedDeckRef}`))?.state).toBe("drop");
  expect(snap.blocks.get(idOf(`deck:${droppedDeckRef}`))?.may.see).toBe(false);
  expect(snap.blocks.get(idOf(`deck:${hiddenDeckRef}`))?.state).toBe("hide");
  expect(snap.blocks.get(idOf("work:recap-live"))?.state).toBe("open");
  expect(snap.blocks.get(idOf("work:recap-live"))?.may.see).toBe(true);

  device.seed(UPLOADER, { type: "arc/mark", key: `deck:${hiddenDeckRef}`, to: CITY, at: NOW - 50_000, body: { to: "open" } });
  await device.settle();
  const reopened = model.sources.archive.getSnapshot();
  expect(reopened.blocks.get(idOf(hiddenDeckRef))?.state).toBe("hide");
  expect(reopened.blocks.get(idOf(`deck:${hiddenDeckRef}`))?.state).toBe("open");
  expect(reopened.blocks.get(idOf(`deck:${hiddenDeckRef}`))?.may.see).toBe(true);

  device.dispose();
});

test("new photos lead the city wall while bilingual Recaps lead the event, collection preview and Mine", async () => {
  const device = start(archiveApp, {
    city: CITY,
    me: UPLOADER,
    residents: [HOST, UPLOADER, EDITOR, COORD],
    now: NOW,
  });
  device.office("coordinator", [COORD]);

  const evRef = `${HOST}~ev-gene`;
  const evId = idOf(evRef);
  device.seed(HOST, {
    type: "ev/event",
    key: "ev-gene",
    to: CITY,
    at: NOW - 200_000,
    body: { title: "Zuzalu Longevity Day", about: "", start: NOW - 180_000, end: NOW - 120_000, place: "Auditorium", tz: "UTC" },
  });
  device.seed(COORD, { type: "ev/review", key: evRef, to: CITY, at: NOW - 190_000, body: { ok: true } });
  device.seed(COORD, {
    type: "arc/channel",
    key: "longevity-topic",
    to: CITY,
    at: NOW - 185_000,
    body: { title: "Zuzalu Longevity", about: "", status: "closed", owner: CITY },
  });
  device.seed(COORD, {
    type: "arc/auto",
    key: `${COORD}~longevity-topic`,
    to: CITY,
    at: NOW - 184_000,
    body: { events: [evRef], tags: [] },
  });

  const coverPic = await device.ctx.files.put(new Uint8Array([137, 80, 78, 71]), "image/png");
  const deckRef = `${UPLOADER}~gene-deck`;
  const deckId = idOf(deckRef);
  const splitRecapId = idOf(`deck:${deckRef}`);
  device.seed(UPLOADER, {
    type: "arc/deck",
    key: "gene-deck",
    to: CITY,
    at: NOW - 150_000,
    body: {
      event: evRef,
      title: "Gene_Therapy_Field_Guide_AV",
      pages: 24,
      cover: { cid: coverPic.cid, type: "image/png", size: coverPic.size, w: 640, h: 360, blob: coverPic.ref },
      creator: [{ name: "Dr. Guest Speaker", roleName: "Speaker" }],
      files: [{ cid: "bafy-gene-slides", type: "application/pdf", size: 4096, name: "Gene_Therapy_Field_Guide_AV.pdf" }],
    },
  });

  const remoteBlobs = new Map<string, Uint8Array>([
    [
      "bafy-remote-gene-orig",
      articleBytes("", {
        title: "What Happens After a Gene Therapy Injection?",
        lead: "From cell basics to plasmid DNA and mRNA.",
        sections: [{ title: "Delivery", t: 0, slide: 1, paragraphs: [{ t: 0, text: "Vectors enter target cells." }] }],
      }),
    ],
    [
      "bafy-remote-gene-zh",
      articleBytes("zh-Hans", {
        title: "基因治疗实战指南：从细胞基础到质粒 DNA 与 mRNA",
        lead: "从细胞基础出发，拆解质粒 DNA 与 mRNA。",
        sections: [{ title: "递送机制", t: 0, slide: 1, paragraphs: [{ t: 0, text: "载体进入靶细胞。" }] }],
      }),
    ],
  ]);
  const requestedCids: string[] = [];
  const origRead = device.ctx.files.read.bind(device.ctx.files);
  vi.spyOn(device.ctx.files, "read").mockImplementation(async (cid: string) => {
    requestedCids.push(cid);
    return remoteBlobs.get(cid) ?? origRead(cid);
  });

  const prefix = splitRecapId.slice(0, 32);
  device.seed(CITY, {
    type: "arc/article",
    key: `${prefix}-orig`,
    to: CITY,
    at: NOW - 140_000,
    body: {
      deck: deckRef,
      lang: "",
      file: "bafy-remote-gene-orig",
      size: remoteBlobs.get("bafy-remote-gene-orig")?.byteLength ?? 100,
    },
  });
  device.seed(CITY, {
    type: "arc/article",
    key: `${prefix}-zh-Hans`,
    to: CITY,
    at: NOW - 139_000,
    body: {
      deck: deckRef,
      lang: "zh-Hans",
      file: "bafy-remote-gene-zh",
      size: remoteBlobs.get("bafy-remote-gene-zh")?.byteLength ?? 100,
    },
  });
  device.seed(CITY, {
    type: "arc/article",
    key: "dead-orphan-orig",
    to: CITY,
    at: NOW - 138_000,
    body: {
      deck: `${UPLOADER}~deleted-deck`,
      lang: "en",
      file: "bafy-remote-dead-orphan",
      size: 120,
    },
  });

  for (let i = 1; i <= 6; i++) {
    device.seed(HOST, {
      type: "arc/file",
      key: `dsc-${i}`,
      to: CITY,
      at: NOW - 10_000 + i * 100,
      body: {
        event: evRef,
        kind: "image",
        title: `DSC00${100 + i}`,
        w: 1600,
        h: 1200,
        file: { cid: `bafy-dsc-${i}`, type: "image/jpeg", size: 2048, name: `DSC00${100 + i}.JPG` },
      },
    });
  }

  const model = device.model<ArchiveModel>("archive");
  const box = await mountClient(model, ["zh-Hans"]);
  frame?.open("archive");

  await vi.waitFor(() => {
    const recapCard = box.querySelector(`[data-block="${splitRecapId}"]`);
    const rowPreview = box.querySelector(".ar-row-cells");
    expect(recapCard ?? rowPreview).not.toBeNull();
    expect([...(model.sources.archive.getSnapshot().blocks.get(splitRecapId)?.articles?.keys() ?? [])]).toEqual([""]);
  });

  expect(requestedCids).not.toContain("bafy-remote-dead-orphan");
  expect(requestedCids).not.toContain("bafy-remote-gene-zh");
  expect(model.sources.archive.getSnapshot().blocks.get(splitRecapId)?.addedAt).toBe(NOW - 140_000);

  const rowCells = [...box.querySelectorAll(".ar-row .ar-row-cell")];
  expect(rowCells[0]?.classList.contains("k-recap")).toBe(true);
  expect(rowCells[1]?.classList.contains("k-deck")).toBe(true);
  expect(rowCells[0]?.textContent).toContain("What Happens After a Gene Therapy Injection?");

  await act(async () => {
    (box.querySelector(".ar-sp-tools .ar-seg button:nth-child(2)") as HTMLElement | null)?.click();
  });

  await vi.waitFor(() => {
    const wallIds = [...box.querySelectorAll(".ar-wall > .ar-wc")].map((el) => el.getAttribute("data-block"));
    const photos = Array.from({ length: 6 }, (_, i) => idOf(`${HOST}~dsc-${6 - i}`));
    expect(wallIds).toEqual([...photos, splitRecapId, deckId]);
  });

  const recapEl = box.querySelector(`.ar-wall > .ar-wc[data-block="${splitRecapId}"]`) as HTMLElement;
  expect(recapEl.querySelector(".ar-wc-box.lk.pic .ar-wc-lkpic")).not.toBeNull();
  expect(recapEl.querySelector(".ar-wc-lkw b")?.textContent).toBe("What Happens After a Gene Therapy Injection?");
  expect(recapEl.querySelector(".ar-wc-t")).toBeNull();
  expect(recapEl.querySelector(".ar-wc-ev")?.textContent).toBe("Zuzalu Longevity Day");
  expect(recapEl.querySelector(".ar-wc-by")?.textContent).toContain("Dr. Guest Speaker");
  expect(recapEl.textContent).toContain("From cell basics to plasmid DNA and mRNA.");
  expect(recapEl.textContent).not.toContain("Gene_Therapy_Field_Guide_AV");

  await act(async () => {
    await applyLanguages(["en"]);
  });
  await vi.waitFor(() => {
    const updated = box.querySelector(`.ar-wall > .ar-wc[data-block="${splitRecapId}"]`) as HTMLElement;
    expect(updated.textContent).toContain("What Happens After a Gene Therapy Injection?");
    expect(updated.textContent).toContain("From cell basics to plasmid DNA and mRNA.");
  });

  frame?.open("archive", `e/${evId.slice(0, 10)}`);
  await vi.waitFor(() => {
    const evWall = [...box.querySelectorAll(".ar-wall > .ar-wc")];
    expect(evWall.slice(0, 2).map((el) => el.getAttribute("data-block"))).toEqual([splitRecapId, deckId]);
    expect(evWall[0]?.classList.contains("wide")).toBe(true);
    expect(evWall[1]?.classList.contains("wide")).toBe(false);
  });

  frame?.open("archive", `u/${UPLOADER}`);
  await vi.waitFor(() => expect(box.querySelector(".ar-sp-tools")).not.toBeNull());
  await act(async () => {
    (box.querySelector(".ar-sp-tools .ar-seg button:nth-child(2)") as HTMLElement | null)?.click();
  });
  await vi.waitFor(() => {
    const mineIds = [...box.querySelectorAll(".ar-wall > .ar-wc")].map((el) => el.getAttribute("data-block"));
    expect(mineIds).toEqual([splitRecapId, deckId]);
  });

  device.dispose();
});

test("ManuscriptText and articleHtml render hero cover from arc/article.body.cover without a matching arc/file block and avoid duplicate cover rendering", async () => {
  const device = start(archiveApp, {
    city: CITY,
    me: EDITOR,
    residents: [HOST, UPLOADER, EDITOR, COORD],
    now: NOW,
  });
  device.office("coordinator", [COORD]);

  const coverCid = "bafkreiherocoveronlyonarticlebody00000000000000000000000000";
  const manuscriptPayload = {
    title: "Standalone Recap With Direct Hero Cover",
    lead: "Hero cover lives on arc/article.body.cover without arc/file in from.",
    sections: [
      {
        t: 0,
        slide: 0,
        title: "Section One",
        paragraphs: [{ t: 0, text: "Body paragraph." }],
      },
    ],
  };
  const storedMs = await device.ctx.files.put(articleBytes("en", manuscriptPayload), "application/json");
  device.seed(EDITOR, {
    type: "arc/article",
    key: "direct-cover:en",
    to: CITY,
    at: NOW - 10_000,
    body: {
      kind: "recap",
      work: "direct-cover",
      title: manuscriptPayload.title,
      lang: "en",
      file: storedMs.cid,
      size: storedMs.size,
      blob: storedMs.ref,
      cover: { cid: coverCid, type: "image/jpeg", size: 54_000, w: 1600, h: 900 },
    },
  });

  await device.settle();
  const snap = device.model<ArchiveModel>("archive").sources.archive.getSnapshot();
  const workBlock = snap.blocks.get(idOf("work:direct-cover"));
  expect(workBlock).toBeDefined();
  if (!workBlock) return;
  expect(workBlock.from).toEqual([]);
  expect(workBlock.pic).toBe(coverCid);
  expect(workBlock.coverCid).toBe(coverCid);

  const hostEl = document.createElement("div");
  document.body.append(hostEl);
  const reactRoot = createRoot(hostEl);

  await act(async () => {
    reactRoot.render(
      <ManuscriptText
        article={manuscriptPayload}
        deck={workBlock}
        blocks={snap.blocks}
        useFile={(cid) => (cid ? `/.well-known/rasl/${cid}` : undefined)}
        lang="en"
        d={null}
        Slide={() => null}
        pageName={(n) => `Slide ${n}`}
        t={(s) => s}
      />,
    );
  });

  const coverImgs = [...hostEl.querySelectorAll('figure[data-cover="true"] img')];
  expect(coverImgs).toHaveLength(1);
  expect(coverImgs[0]?.getAttribute("src")).toBe(`/.well-known/rasl/${coverCid}`);

  const duplicatePayload = {
    ...manuscriptPayload,
    sections: [
      {
        t: 0,
        slide: 0,
        title: "Section One",
        paragraphs: [
          { t: 0, kind: "figure" as const, cid: coverCid, text: "Already inline" },
          { t: 5, text: "Body paragraph." },
        ],
      },
    ],
  };

  await act(async () => {
    reactRoot.render(
      <ManuscriptText
        article={duplicatePayload}
        deck={workBlock}
        blocks={snap.blocks}
        useFile={(cid) => (cid ? `blob:${cid}` : undefined)}
        title={duplicatePayload.title}
        lang="en"
        d={null}
        Slide={() => null}
        pageName={(n) => `Slide ${n}`}
        t={(s) => s}
      />,
    );
  });

  expect(hostEl.querySelectorAll('figure[data-cover="true"]')).toHaveLength(0);
  expect(hostEl.querySelectorAll("figure img")).toHaveLength(1);

  const exportedWithHero = articleHtml("Fallback", "en", manuscriptPayload, new Map(), new Map(), coverCid);
  expect(exportedWithHero).toContain(
    `<figure class="cover"><img src="/.well-known/rasl/${coverCid}" alt="${manuscriptPayload.title}"></figure>`,
  );

  const exportedDedup = articleHtml("Fallback", "en", duplicatePayload, new Map(), new Map(), coverCid);
  expect(exportedDedup).not.toContain('<figure class="cover">');
  expect(exportedDedup).toContain(
    `<figure><img src="/.well-known/rasl/${coverCid}" alt="Already inline"><figcaption>Already inline</figcaption></figure>`,
  );

  await act(async () => reactRoot.unmount());
  hostEl.remove();
  device.dispose();
});
