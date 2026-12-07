import { checkCommandSchemas, checkCommandsOffline, start } from "@pol/app-kit/testing";
import { utf8 } from "@pol/zu";
import { expect, test } from "vitest";
import * as postApp from "../src/index.ts";
import type { PostModel } from "../src/model.ts";

const NOW = Date.UTC(2026, 10, 26, 14, 0, 0);

test("post commands pass schema and offline dead-host checks on cold start", async () => {
  const dev = start(postApp, {
    me: "did:zu:ada",
    city: "did:zu:city",
    residents: ["did:zu:ada"],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  const model = dev.model<PostModel>("post");

  expect(checkCommandSchemas("post", model.commands)).toEqual([]);
  expect(await checkCommandsOffline("post", model.commands)).toEqual([]);

  const listed = await model.commands.list.run({});
  expect(listed.ok).toBe(true);
  if (listed.ok) {
    expect(listed.data.drafts.length).toBeGreaterThanOrEqual(1);
    expect(listed.data.slotTimes).toEqual(["12:00", "17:00"]);
  }

  const accs = await model.commands.accounts.run({});
  expect(accs.ok).toBe(true);
  if (accs.ok) {
    expect(accs.data.platforms.length).toBe(6);
  }

  dev.dispose();
});

test("cold-start headless post commands handle create, update, uploadMedia, schedule, publish, receipt signing, and exact error codes", async () => {
  const publishedCalls: unknown[] = [];
  const scheduledCalls: unknown[] = [];
  const dev = start(postApp, {
    me: "did:zu:ada",
    city: "did:zu:city",
    residents: ["did:zu:ada"],
    now: NOW,
    services: {
      bsky: async (call, input) => {
        if (call === "state") {
          return {
            on: true,
            broken: false,
            authKind: "password",
            queued: 0,
            accounts: [{ id: "did:plc:ada", handle: "ada.bsky.social", name: "Ada", owner: "me", broken: false }],
          };
        }
        if (call === "queue") return { jobs: [] };
        if (call === "upload") return { ok: true };
        if (call === "schedule") {
          scheduledCalls.push(input);
          return { ok: true };
        }
        if (call === "unschedule") return { ok: true };
        if (call === "publish") {
          publishedCalls.push(input);
          return { items: [{ id: "bsky-post-1", url: "https://bsky.app/profile/ada/post/1" }] };
        }
        return {};
      },
    },
  });
  const model = dev.model<PostModel>("post");
  await model.commands.refreshConnections.run({});

  const missing = await model.commands.show.run({ id: "missing-draft" });
  expect(missing.ok).toBe(false);
  if (!missing.ok) {
    expect(missing.error.code).toBe("not_found");
    expect(missing.error.nextStep).toContain("post.list");
  }

  const badSlots = await model.commands.setSlotTimes.run({ times: ["not-a-time"] });
  expect(badSlots.ok).toBe(false);
  if (!badSlots.ok) expect(badSlots.error.code).toBe("invalid");

  const forbiddenDelegated = await model.commands.disconnect.run({ platform: "bsky", owner: "delegated", id: "did:plc:ada" });
  expect(forbiddenDelegated.ok).toBe(false);
  if (!forbiddenDelegated.ok) expect(forbiddenDelegated.error.code).toBe("forbidden");

  const media = await model.commands.uploadMedia.run({
    bytes: utf8("PNG_BYTES"),
    mime: "image/png",
    alt: "Community banner",
  });
  expect(media.ok).toBe(true);
  if (!media.ok) throw new Error("uploadMedia failed");

  const created = await model.commands.create.run({
    text: "Hello from Zuzalu CLI",
    targets: [{ platform: "bsky", owner: "me", account: "did:plc:ada" }],
  });
  expect(created.ok).toBe(true);
  if (!created.ok) throw new Error("create failed");

  const updated = await model.commands.update.run({
    id: created.data.code,
    segments: [{ id: "seg-1", text: "Hello from Zuzalu CLI", media: [media.data] }],
    tag: "Updates",
  });
  expect(updated.ok).toBe(true);

  const badSchedule = await model.commands.schedule.run({ id: created.data.code, runAt: NOW - 1000 });
  expect(badSchedule.ok).toBe(false);
  if (!badSchedule.ok) expect(badSchedule.error.code).toBe("invalid");

  const scheduled = await model.commands.schedule.run({ id: created.data.code, runAt: NOW + 3_600_000 });
  expect(scheduled.ok).toBe(true);
  expect(scheduledCalls).toHaveLength(1);

  const unscheduled = await model.commands.unschedule.run({ id: created.data.code });
  expect(unscheduled.ok).toBe(true);

  const published = await model.commands.publish.run({ id: created.data.code });
  expect(published.ok).toBe(true);
  if (published.ok) {
    expect(published.data.sentCount).toBe(1);
    expect(published.data.errors).toEqual([]);
  }
  expect(publishedCalls).toHaveLength(1);
  expect(dev.records("post/note")).toHaveLength(1);

  const afterPublish = await model.commands.list.run({});
  expect(afterPublish.ok).toBe(true);
  if (afterPublish.ok) {
    expect(afterPublish.data.posted).toHaveLength(1);
    const note = afterPublish.data.posted[0];
    if (!note) throw new Error("expected posted note");
    const taken = await model.commands.takeDown.run({ id: note.code });
    expect(taken.ok).toBe(true);
  }
  expect(model.commands.remove.confirm).toBe(true);
  expect(model.commands.takeDown.confirm).toBe(true);

  dev.dispose();
});
