import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import { buildZuPostCityPayload } from "../src/client/zupost-bridge.ts";
import * as postApp from "../src/index.ts";
import type { PostModel } from "../src/model.ts";

const NOW = Date.UTC(2026, 10, 26, 14, 0, 0);

test("upsertReceipt merges multi-platform overseas receipts into one post/note without dropping the draft", async () => {
  const dev = start(postApp, {
    me: "did:zu:ada",
    city: "did:zu:city",
    residents: ["did:zu:ada"],
    now: NOW,
  });
  const model = dev.model<PostModel>("post");

  const created = await model.commands.create.run({
    text: "ZuChiangMai Autumn Recap",
    targets: [],
  });
  expect(created.ok).toBe(true);
  if (!created.ok) throw new Error("create failed");

  const first = await model.commands.upsertReceipt.run({
    draftId: created.data.id,
    platform: "substack",
    url: "https://zuchiangmai.substack.com/p/autumn-recap",
    text: "ZuChiangMai Autumn Recap",
    archiveDraft: false,
  });
  expect(first.ok).toBe(true);
  if (!first.ok) throw new Error("first upsertReceipt failed");
  expect(first.data.receiptCount).toBe(1);

  const second = await model.commands.upsertReceipt.run({
    draftId: created.data.id,
    noteKey: first.data.noteKey,
    platform: "x-article",
    url: "https://x.com/zuchiangmai/article/1001",
    archiveDraft: false,
  });
  expect(second.ok).toBe(true);
  if (!second.ok) throw new Error("second upsertReceipt failed");
  expect(second.data.noteKey).toBe(first.data.noteKey);
  expect(second.data.receiptCount).toBe(2);

  const dup = await model.commands.upsertReceipt.run({
    draftId: created.data.id,
    noteKey: first.data.noteKey,
    platform: "x-article",
    url: "https://x.com/zuchiangmai/article/1001",
    archiveDraft: false,
  });
  expect(dup.ok).toBe(true);
  if (!dup.ok) throw new Error("dup upsertReceipt failed");
  expect(dup.data.receiptCount).toBe(2);

  const stillHasDraft = model.sources.studio
    .getSnapshot()
    .drafts.some((d) => d.id === created.data.id && d.segments.some((s) => s.text.includes("Autumn Recap")));
  expect(stillHasDraft).toBe(true);

  const third = await model.commands.upsertReceipt.run({
    draftId: created.data.id,
    noteKey: first.data.noteKey,
    platform: "linkedin",
    url: "https://www.linkedin.com/feed/update/urn:li:activity:777",
    archiveDraft: true,
  });
  expect(third.ok).toBe(true);
  if (!third.ok) throw new Error("third upsertReceipt failed");
  expect(third.data.receiptCount).toBe(3);

  const draftArchived = !model.sources.studio.getSnapshot().drafts.some((d) => d.segments.some((s) => s.text.includes("Autumn Recap")));
  expect(draftArchived).toBe(true);

  const badChannel = await model.commands.upsertReceipt.run({
    platform: "INVALID CHANNEL!",
    url: "https://example.com/1",
  });
  expect(badChannel.ok).toBe(false);

  expect(dev.records("post/note")).toHaveLength(1);
  dev.dispose();
});

test("buildZuPostCityPayload exports entities, events, real drafts, and posted receipts", async () => {
  const dev = start(postApp, {
    me: "did:zu:ada",
    city: "did:zu:city",
    residents: ["did:zu:ada"],
    now: NOW,
  });
  const model = dev.model<PostModel>("post");

  const created = await model.commands.create.run({
    text: "ZuChiangMai Field Report",
    targets: [],
  });
  expect(created.ok).toBe(true);
  if (!created.ok) throw new Error("create failed");

  await model.commands.upsertReceipt.run({
    draftId: created.data.id,
    platform: "substack",
    url: "https://zuchiangmai.substack.com/p/field-report",
    text: "ZuChiangMai Field Report",
    archiveDraft: false,
  });

  const payload = buildZuPostCityPayload(
    model.sources.studio.getSnapshot(),
    {
      loaded: true,
      rows: new Map([
        [
          "ev-1",
          {
            event: "ev-1",
            title: "Longevity Roundtable",
            start: NOW,
            end: NOW + 3_600_000,
            place: "Hall A",
            cancelled: false,
            materials: [],
          },
        ],
      ]),
    },
    "Ada",
  );

  expect(Array.isArray(payload.entities)).toBe(true);
  expect((payload.entities as readonly unknown[]).length).toBeGreaterThanOrEqual(2);
  expect(Array.isArray(payload.events)).toBe(true);
  expect((payload.events as readonly { readonly id: string }[])[0]?.id).toBe("ev-1");
  expect(Array.isArray(payload.drafts)).toBe(true);
  expect((payload.drafts as readonly unknown[]).length).toBe(1);
  expect(Array.isArray(payload.posted)).toBe(true);
  expect((payload.posted as readonly unknown[]).length).toBe(1);

  dev.dispose();
});
