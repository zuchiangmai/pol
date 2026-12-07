import { start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import * as postApp from "../src/index.ts";
import type { PostModel } from "../src/model.ts";
import { drivePost } from "./cmd-driver.ts";

const NOW = Date.UTC(2026, 10, 28, 4, 0, 0);
const ADA = "did:zu:ada";

test("refreshReplies fetches platforms in parallel, preserves cached replies on error, forwards force, and syncs host repliedText", async () => {
  const xCalls: ValueMap[] = [];
  const bskyCalls: ValueMap[] = [];
  let xMode: "ok" | "fail" = "ok";

  const device = start(postApp, {
    me: ADA,
    now: NOW,
    services: {
      x: async (call: string, input: ValueMap): Promise<ValueMap> => {
        if (call === "state") {
          return {
            on: true,
            broken: false,
            authKind: "oauth",
            queued: 0,
            accounts: [{ id: "x1", handle: "ada_x", name: "Ada X", owner: "me", broken: false }],
          };
        }
        if (call === "queue") return { jobs: [] };
        if (call === "replies") {
          xCalls.push(input);
          if (xMode === "fail") throw new Error("x rate limit reached (429)");
          return {
            items: [
              {
                id: "xr1",
                postId: "xp1",
                authorName: "Carl",
                authorHandle: "@carl",
                text: "Cached X mention",
                at: NOW - 10_000,
              },
            ],
            syncedAt: NOW,
          };
        }
        return {};
      },
      bsky: async (call: string, input: ValueMap): Promise<ValueMap> => {
        if (call === "state") {
          return {
            on: true,
            broken: false,
            authKind: "password",
            queued: 0,
            accounts: [{ id: "b1", handle: "ada.bsky.social", name: "Ada", owner: "me", broken: false }],
          };
        }
        if (call === "queue") return { jobs: [] };
        if (call === "replies") {
          bskyCalls.push(input);
          return {
            items: [
              {
                id: "br1",
                postId: "bp1",
                authorName: "Bob",
                authorHandle: "@bob",
                text: "Answered on another device",
                at: NOW - 5_000,
                repliedText: "Thanks Bob",
                repliedAt: NOW - 1_000,
              },
            ],
            syncedAt: NOW + 1_000,
          };
        }
        return {};
      },
    },
  });

  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  await model.refreshConnections();

  await model.refreshReplies();
  expect(xCalls).toHaveLength(1);
  expect(xCalls[0]?.force).toBeUndefined();
  expect(bskyCalls).toHaveLength(1);

  let snap = model.sources.studio.getSnapshot();
  expect(snap.replies.map((r) => r.id)).toEqual(["br1", "xr1"]);
  expect(snap.replies[0]?.repliedText).toBe("Thanks Bob");
  expect(snap.repliesSyncedAt).toBe(NOW + 1_000);
  expect(snap.replyErrors).toBeUndefined();
  expect(model.sources.tile.getSnapshot()).toMatchObject({ waiting: 1, unread: true });

  xMode = "fail";
  await model.refreshReplies({ force: true });
  expect(xCalls[1]?.force).toBe(true);
  expect(bskyCalls[1]?.force).toBe(true);

  snap = model.sources.studio.getSnapshot();
  expect(snap.replies.map((r) => r.id)).toEqual(["br1", "xr1"]);
  expect(snap.replyErrors?.["X @ada_x"]).toContain("429");
});

test("offline reply cache preserves replies and sent status while offline", async () => {
  const device = start(postApp, {
    me: ADA,
    now: NOW,
    services: {
      bsky: async (call: string): Promise<ValueMap> => {
        if (call === "state") {
          return {
            on: true,
            broken: false,
            authKind: "password",
            queued: 0,
            accounts: [{ id: "b1", handle: "ada.bsky.social", name: "Ada", owner: "me", broken: false }],
          };
        }
        if (call === "queue") return { jobs: [] };
        if (call === "replies") {
          return {
            items: [
              {
                id: "br-offline",
                postId: "bp1",
                authorName: "Lin",
                authorHandle: "@lin.bsky.social",
                text: "Can I read cached comments offline?",
                at: NOW - 2_000,
              },
            ],
            syncedAt: NOW,
          };
        }
        if (call === "reply") return { id: "sent-1", url: "https://bsky.app/profile/ada.bsky.social/post/sent1" };
        return {};
      },
    },
  });

  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  await model.refreshConnections();
  await model.refreshReplies();

  const first = model.sources.studio.getSnapshot().replies[0];
  expect(first?.id).toBe("br-offline");
  if (!first) throw new Error("missing reply");
  await model.sendReply(first, "Yes!");

  device.online(false);
  await model.refreshReplies({ force: true });

  const offlineSnap = model.sources.studio.getSnapshot();
  expect(offlineSnap.replies).toHaveLength(1);
  expect(offlineSnap.replies[0]).toMatchObject({ id: "br-offline", repliedText: "Yes!" });
  expect(offlineSnap.replyErrors).toBeDefined();
});

test("a reply opened on this device stops counting as waiting, and stays opened after the next sync and in the cache", async () => {
  const device = start(postApp, {
    me: ADA,
    now: NOW,
    services: {
      bsky: async (call: string): Promise<ValueMap> => {
        if (call === "state") {
          return {
            on: true,
            broken: false,
            authKind: "password",
            queued: 0,
            accounts: [{ id: "b1", handle: "ada.bsky.social", name: "Ada", owner: "me", broken: false }],
          };
        }
        if (call === "queue") return { jobs: [] };
        if (call === "replies") {
          return {
            items: [
              { id: "br-1", postId: "bp1", authorName: "Lin", authorHandle: "@lin", text: "First", at: NOW - 2_000 },
              { id: "br-2", postId: "bp1", authorName: "Mo", authorHandle: "@mo", text: "Second", at: NOW - 1_000 },
            ],
            syncedAt: NOW,
          };
        }
        return {};
      },
    },
  });
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  await model.refreshConnections();
  await model.refreshReplies();
  expect(model.sources.tile.getSnapshot()).toMatchObject({ waiting: 2, unread: true });

  const second = model.sources.studio.getSnapshot().replies.find((r) => r.id === "br-2");
  if (!second) throw new Error("missing reply");
  await model.markRepliesSeen([second.uid]);
  expect(model.sources.tile.getSnapshot()).toMatchObject({ waiting: 1, unread: true });
  expect(model.sources.studio.getSnapshot().replies.find((r) => r.id === "br-2")?.seenAt).toBe(NOW);

  await model.refreshReplies({ force: true });
  expect(model.sources.studio.getSnapshot().replies.find((r) => r.id === "br-2")?.seenAt).toBe(NOW);
  expect(model.sources.tile.getSnapshot()).toMatchObject({ waiting: 1 });
  const cached = [...device.kept.values()].find((v) => v.kind === "reply-cache");
  expect(JSON.stringify(cached)).toContain('"seenAt"');

  const first = model.sources.studio.getSnapshot().replies.find((r) => r.id === "br-1");
  if (!first) throw new Error("missing reply");
  device.online(false);
  await model.markRepliesSeen([first.uid]);
  expect(model.sources.tile.getSnapshot()).toMatchObject({ waiting: 0, unread: false });
});
