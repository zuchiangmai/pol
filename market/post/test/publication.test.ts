import { start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { buildZuPostCityPayload, mapDraftForZuPost } from "../src/client/zupost-bridge.ts";
import * as post from "../src/index.ts";
import type { PostModel } from "../src/model.ts";
import { drivePost } from "./cmd-driver.ts";

const city = "did:zu:city";
const me = "did:zu:editor";
const source = `${me}~illustrated`;
const title = "Notes on motion";
const lead = "A guide to movement.";
const slides = Array.from({ length: 17 }, (_, i) => 2 * i + 1);
const text = [
  "## Getting started",
  "Try **moving** every day.",
  "### A routine",
  "- Warm up",
  "1. Repeat",
  "> Stay **active**.\n> — Coach",
  "*For beginners.*",
  ...slides.map((n) => `![Diagram ${n}](slide:${n})`),
].join("\n\n");

async function fixture(omitLast = false) {
  const saved: unknown[] = [];
  const uploaded: unknown[] = [];
  const calls: string[] = [];
  const device = start(post, {
    me,
    city,
    residents: [me],
    services: {
      x: async (cmd: string, input: ValueMap): Promise<ValueMap> => {
        calls.push(cmd);
        if (cmd === "state") return { on: true, broken: false, authKind: "oauth", queued: 0, account: { id: "42", handle: "editor" } };
        if (cmd === "upload" && input.bytes) uploaded.push(input.cid);
        if (cmd === "savedraft") {
          saved.push(input.article);
          return { items: [{ id: "77" }] };
        }
        return {};
      },
    },
  });
  const figures = await Promise.all(
    slides.map(async (slide) => {
      const { cid, type, size, ref } = await device.ctx.files.put(new Uint8Array([255, 216, slide, 255, 217]), "image/jpeg");
      return { slide, cid, type, size, w: 960, h: 540, blob: ref };
    }),
  );
  const cids = figures.map((f) => f.cid);
  if (omitLast) figures.pop();
  device.seed(me, {
    type: "arc/item",
    key: "illustrated",
    to: city,
    body: {
      kind: "text",
      title,
      text,
      publication: { lead, figures: figures.reverse() },
    },
  });
  await device.settle();
  const model = drivePost(device.model<PostModel>("post"));
  await model.refreshConnections();
  await device.settle();
  return { device, model, cids, saved, uploaded, calls };
}

test("Archive reopens as a Post article and saves an ordered, illustrated X draft without publishing", async () => {
  const { device, model, cids, saved, uploaded, calls } = await fixture();
  try {
    device.online(false);
    const id = await model.createDraftFromRefs([source]);
    const snapshot = model.sources.studio.getSnapshot();
    const draft = snapshot.drafts.find((item) => item.id === id);
    expect(draft).toMatchObject({ format: "article", title, lead, from: [source] });
    if (!draft?.blocks) throw new Error("Missing article blocks");
    expect(draft.blocks.map((b) => b.text).filter(Boolean)).toEqual([
      "Getting started",
      "Try moving every day.",
      "A routine",
      "• Warm up",
      "1. Repeat",
      "Stay active.",
      "For beginners.",
    ]);
    expect(draft.blocks.filter((b) => b.kind === "image").map((b) => b.media?.cid)).toEqual(cids);
    const bridge = mapDraftForZuPost(draft);
    expect(bridge.articleBlocks?.[1]).toMatchObject({ marks: [[4, 10]] });
    expect(bridge.articleBlocks?.[5]).toMatchObject({ kind: "quote", cite: "Coach", marks: [[5, 11]] });
    expect(
      mapDraftForZuPost({
        ...draft,
        blocks: [
          { id: "list", kind: "paragraph", text: "• A\n• Try & move", html: "<ul><li>A</li><li>Try &amp; <strong>move</strong></li></ul>" },
        ],
      }).articleBlocks,
    ).toEqual([{ kind: "paragraph", text: "• A\n• Try & move", marks: [[12, 16]] }]);
    expect(bridge.articleBlocks?.slice(7)).toEqual(
      slides.map((n, i) => ({
        kind: "image",
        caption: `Diagram ${n}`,
        assetCids: [cids[i]],
      })),
    );
    expect(buildZuPostCityPayload(snapshot).drafts).toContainEqual(
      expect.objectContaining({
        id: source,
        format: "article",
        title,
        lead,
        assetCids: cids,
        articleBlocks: bridge.articleBlocks,
        mediaCount: 17,
      }),
    );
    device.online(true);
    await device.settle();
    await model.pushXArticleDraft(id, { platform: "x", owner: "me", account: "42" });
    expect(calls).not.toContain("publish");
    expect(uploaded).toEqual(cids);
    expect(saved).toEqual([
      {
        title,
        lead,
        draftOnly: true,
        blocks: [
          { kind: "heading", text: "Getting started" },
          { kind: "paragraph", text: "Try moving every day.", html: "Try <strong>moving</strong> every day." },
          { kind: "heading", text: "A routine", html: "<h3>A routine</h3>" },
          { kind: "paragraph", text: "• Warm up", html: "<ul><li>Warm up</li></ul>" },
          { kind: "paragraph", text: "1. Repeat", html: "<ol><li>Repeat</li></ol>" },
          { kind: "quote", text: "Stay active.\n— Coach", html: "Stay <strong>active</strong>.<br />— Coach" },
          { kind: "paragraph", text: "For beginners.", html: "<em>For beginners.</em>" },
          ...slides.map((n, i) => ({
            kind: "image",
            media: { cid: cids[i], mime: "image/jpeg", alt: `Diagram ${n}` },
            caption: `Diagram ${n}`,
          })),
        ],
      },
    ]);
  } finally {
    device.dispose();
  }
});

test("an incomplete page map cannot silently turn a manuscript into a partial draft", async () => {
  const { device, model } = await fixture(true);
  try {
    const before = model.sources.studio.getSnapshot().drafts;
    await expect(model.createDraftFromRefs([source])).rejects.toThrow("Check the article and its images");
    const snapshot = model.sources.studio.getSnapshot();
    expect(snapshot.drafts).toEqual(before);
    expect(buildZuPostCityPayload(snapshot).drafts).not.toContainEqual(expect.objectContaining({ id: source }));
  } finally {
    device.dispose();
  }
});
