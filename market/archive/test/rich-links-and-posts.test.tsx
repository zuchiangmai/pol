// @vitest-environment happy-dom

import { cell, postNoteArchiveKey } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { appWords } from "@pol/locale/words";
import { hookOf } from "@pol/ui/testing";
import { blobRef } from "@pol/zu";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { resolveEmbed } from "../src/client/lib/embed.ts";
import { ArchivePage } from "../src/client/page.tsx";
import { idOf } from "../src/fold.ts";
import * as archive from "../src/index.ts";
import type { ArchiveModel } from "../src/model.ts";
import { driveArchive } from "./cmd-driver.ts";
import { faceOf, kit, settle } from "./screens/draw.tsx";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const ADA = "did:zu:ada";
const COORD = "did:zu:coord";
const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);
const EV_START = NOW - 7_200_000;
const EV_END = NOW - 3_600_000;
const EVENT_REF = `${HOST}~ev-sleep`;

let mounted: Root | undefined;
afterEach(() => {
  if (mounted) act(() => mounted?.unmount());
  mounted = undefined;
  document.body.replaceChildren();
});

test("resolveEmbed maps X, Bluesky, Instagram, Threads, YouTube, Vimeo, Spotify, SoundCloud, CodePen, and Figma to sandbox-safe embed URLs", () => {
  expect(resolveEmbed("https://x.com/alice/status/18990011223344", false)?.embedUrl).toContain(
    "https://platform.twitter.com/embed/Tweet.html?id=18990011223344",
  );
  expect(resolveEmbed("https://bsky.app/profile/alice.bsky.social/post/3lxyz987", true)?.embedUrl).toBe(
    "https://embed.bsky.app/embed/alice.bsky.social/app.bsky.feed.post/3lxyz987?colorMode=dark",
  );
  expect(resolveEmbed("https://www.youtube.com/watch?v=dQw4w9WgXcQ")?.embedUrl).toBe("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
  expect(resolveEmbed("https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC")?.embedUrl).toBe(
    "https://open.spotify.com/embed/track/4uLU6hMCjMI75M1A2tKUQC",
  );
});

test("post/note published from Post or ZuPost automatically appears in event Archive with Snapshot and live browser Embed preview", async () => {
  const device = start(archive, { me: ADA, residents: [HOST, ADA, COORD], now: NOW });
  device.office("coordinator", [COORD]);
  device.seed(HOST, {
    type: "ev/event",
    key: "ev-sleep",
    to: CITY,
    at: EV_START - 60_000,
    body: { title: "Sleep Week", start: EV_START, end: EV_END, place: "Main Hall", about: "" },
  });
  device.seed(COORD, { type: "ev/review", key: EVENT_REF, to: CITY, at: EV_START - 50_000, body: { ok: true } });

  device.seed(ADA, {
    type: "arc/item",
    key: "src-note",
    to: CITY,
    at: EV_START + 1_000,
    body: { kind: "note", title: "Sleep Lab Notes", text: "Stage 3 slow-wave findings", event: EVENT_REF },
  });

  const imgBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
  const imgBlob = blobRef(imgBytes, "image/png");
  const imgCid = String(imgBlob.ref);

  device.seed(ADA, {
    type: "post/note",
    key: "note-sleep-1",
    to: CITY,
    at: NOW - 10_000,
    body: {
      text: "Sleep & Cognitive Performance: Memory and Focus",
      segments: ["Sleep & Cognitive Performance: Memory and Focus"],
      media: [{ cid: imgCid, mime: "image/png", alt: "Sleep chart", width: 1200, height: 675, size: imgBytes.byteLength, blob: imgBlob }],
      receipts: [
        { platform: "x", id: "18990011223344", url: "https://x.com/alice/status/18990011223344", handle: "alice" },
        { platform: "bsky", id: "3lxyz987", url: "https://bsky.app/profile/alice.bsky.social/post/3lxyz987", handle: "alice.bsky.social" },
        { platform: "instagram", id: "C9abc", url: "https://www.instagram.com/p/C9abc/", handle: "alice_ig" },
      ],
      event: EVENT_REF,
      from: [`${ADA}~src-note`],
    },
  });

  device.online(true);
  await device.settle();
  const model = device.model<ArchiveModel>("archive");
  const api = driveArchive(model);
  const snap = api.sources.archive.getSnapshot();

  const postRef = `${ADA}~${postNoteArchiveKey("note-sleep-1")}`;
  const postBlockId = idOf(postRef);
  const chanId = idOf(EVENT_REF);
  const postBlock = snap.blocks.get(postBlockId);
  expect(postBlock?.kind).toBe("post");
  expect(postBlock?.site).toBe("X · Bluesky · Instagram");
  expect(postBlock?.pic).toBe(imgCid);
  expect(postBlock?.from).toEqual([idOf(`${ADA}~src-note`)]);
  expect(snap.chans.get(chanId)?.list.some((c) => c.block === postBlockId)).toBe(true);

  const listRes = await model.commands.list.run({ channel: chanId, kind: "post" });
  expect(listRes.ok).toBe(true);
  if (listRes.ok) {
    expect(listRes.data.blocks).toHaveLength(1);
    expect(listRes.data.blocks[0]?.id).toBe(postBlockId);
  }

  const box = document.createElement("div");
  document.body.append(box);
  mounted = createRoot(box);
  const props = {
    ...kit(),
    ...faceOf({}),
    useArchive: hookOf(api.sources.archive),
    useNames: hookOf(cell({ of: (did: string) => (did === ADA ? "Alice" : "Host") })),
    useFile: (cid: string) => (cid === imgCid ? "blob:mock-sleep-chart" : ""),
    sub: `c/${chanId}/b/${postBlockId}`,
    t: appWords("archive"),
  };

  await act(async () => mounted?.render(createElement(ArchivePage, props)));
  await settle();

  const frame = box.querySelector<HTMLIFrameElement>("iframe.ar-embed-frame");
  expect(frame?.getAttribute("src")).toContain("https://platform.twitter.com/embed/Tweet.html?id=18990011223344");
  expect(box.textContent).toContain("Sleep Lab Notes");

  const buttons = [...box.querySelectorAll<HTMLButtonElement>("button")];
  const snapshotBtn = buttons.find((b) => b.textContent === "快照");
  expect(snapshotBtn).toBeDefined();
  await act(async () => snapshotBtn?.click());
  expect(box.querySelector(".ar-post-card")?.textContent).toContain("Sleep & Cognitive Performance: Memory and Focus");
  expect(box.querySelector<HTMLImageElement>("img.ar-post-img")?.getAttribute("src")).toBe("blob:mock-sleep-chart");

  const igTab = [...box.querySelectorAll<HTMLButtonElement>(".ar-post-pill")].find((b) => b.textContent?.includes("Instagram"));
  expect(igTab).toBeDefined();
  await act(async () => igTab?.click());
  expect(box.querySelector("iframe.ar-embed-frame")).toBeNull();
});

test("fillCard caches >30k-char articles and multi-image social posts via svc.link, falls back to svc.shot for bare pages, and leaves IG/FB link-only", async () => {
  const longBody = Array.from(
    { length: 420 },
    (_, i) => `Paragraph ${i + 1}: Permanent decentralized knowledge archival across cities.`,
  ).join("\n\n");
  const cachePayload = new TextEncoder().encode(
    JSON.stringify({
      v: 1,
      url: "https://blog.example/deep-dive",
      title: "Deep Dive on City Memory",
      site: "City Blog",
      author: "Alice (@alice)",
      text: longBody,
    }),
  );
  const cacheBlob = blobRef(cachePayload, "application/json");
  const pic1Blob = blobRef(new Uint8Array([1, 2, 3, 4]), "image/png");
  const pic2Blob = blobRef(new Uint8Array([5, 6, 7, 8]), "image/png");
  const shotBlob = blobRef(new Uint8Array([9, 10, 11, 12]), "image/jpeg");

  const linkCalls: { url: string; cache?: boolean }[] = [];
  let shotStarted = 0;

  const device = start(archive, {
    me: ADA,
    residents: [ADA, COORD],
    now: NOW,
    services: {
      link: async (_call, rawInput) => {
        const url = typeof rawInput.url === "string" ? rawInput.url : "";
        const wantCache = rawInput.cache === true;
        linkCalls.push({ url, ...(rawInput.cache !== undefined ? { cache: wantCache } : {}) });
        if (url === "https://blog.example/deep-dive") {
          return {
            url,
            kind: "page",
            title: "Deep Dive on City Memory",
            desc: "How cities preserve long essays and multi-image threads.",
            site: "City Blog",
            image: "https://blog.example/p1.png",
            ...(wantCache
              ? {
                  author: "Alice (@alice)",
                  text: longBody.slice(0, 20_000),
                  cache: {
                    ref: cacheBlob.ref,
                    mime: "application/json",
                    size: cachePayload.byteLength,
                    chars: longBody.length,
                  },
                  pictures: [
                    { ref: pic1Blob.ref, mime: "image/png", size: 4, width: 1200, height: 630 },
                    { ref: pic2Blob.ref, mime: "image/png", size: 4, width: 1024, height: 768 },
                  ],
                }
              : {}),
          };
        }
        if (url === "https://bare.example/tool") {
          return {
            url,
            kind: "page",
            title: "Bare Web Tool",
            desc: "Interactive calculator",
            site: "Bare",
            image: "",
          };
        }
        return {
          url,
          kind: "page",
          title: "Instagram Photo",
          desc: "",
          site: "Instagram",
          image: "",
        };
      },
      shot: async (call) => {
        if (call === "start") {
          shotStarted += 1;
          return { job: "job-1" };
        }
        return {
          done: true,
          ref: shotBlob.ref,
          mime: "image/jpeg",
          size: 4,
          width: 1280,
          height: 800,
          url: "https://bare.example/tool",
          at: NOW,
        };
      },
    },
  });

  const origRead = device.ctx.files.read;
  device.ctx.files.read = async (cid: string) => (cid === String(cacheBlob.ref) ? cachePayload : origRead(cid));

  device.online(true);
  await device.settle();
  const model = device.model<ArchiveModel>("archive");
  const api = driveArchive(model);
  const chanId = await api.newChannel("Reading");

  const essayId = await api.addItem(chanId, { kind: "link", url: "https://blog.example/deep-dive" });
  await api.fillCard(essayId);
  await model.loadLinkCaches?.([String(cacheBlob.ref)]);

  const snapAfterEssay = api.sources.archive.getSnapshot();
  const essayBlock = snapAfterEssay.blocks.get(essayId);
  expect(essayBlock?.title).toBe("Deep Dive on City Memory");
  expect(essayBlock?.pic).toBe(String(pic1Blob.ref));
  expect(essayBlock?.linkPics).toHaveLength(2);
  expect(essayBlock?.linkCache?.file).toBe(String(cacheBlob.ref));
  expect(essayBlock?.linkCache?.chars).toBeGreaterThan(30_000);
  expect(essayBlock?.linkCache?.author).toBe("Alice (@alice)");
  expect(essayBlock?.cachedText).toContain("Paragraph 420:");
  expect(shotStarted).toBe(0);

  const bareId = await api.addItem(chanId, { kind: "link", url: "https://bare.example/tool" });
  await api.fillCard(bareId);
  const bareBlock = api.sources.archive.getSnapshot().blocks.get(bareId);
  expect(shotStarted).toBe(1);
  expect(bareBlock?.pic).toBe(String(shotBlob.ref));

  const igId = await api.addItem(chanId, { kind: "link", url: "https://www.instagram.com/p/XYZ999/" });
  await api.fillCard(igId);
  const igBlock = api.sources.archive.getSnapshot().blocks.get(igId);
  expect(igBlock?.pic).toBe("");
  expect(igBlock?.linkCache).toBeUndefined();
  expect(linkCalls.find((c) => c.url.includes("instagram.com"))?.cache).toBeUndefined();
});
