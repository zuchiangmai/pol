import { checkUnit, claimCode, SEAT_CLAIM_TYPE, seatDid, seatInviteKey, seatLock } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import type { CityView } from "@pol/contract/city";
import { grantKey, SOCIAL_GRANT_TYPE } from "@pol/contract/svc/social";
import { INVITE_TYPE, sha256, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import * as postApp from "../src/index.ts";
import type { PostModel } from "../src/model.ts";
import { resolveSocialGrants, socialGrantsUnit } from "../src/units.ts";
import { drivePost } from "./cmd-driver.ts";

const NOW = Date.UTC(2026, 10, 26, 4, 0, 0);
const CITY = "did:zu:city";
const ADA = "did:zu:ada";
const BOB = "did:zu:bob";
const SAEL = "did:zu:sael";
const MALLORY = "did:zu:mallory";

const baseCityView = (over: Partial<CityView> = {}): CityView => ({
  did: CITY,
  label: "Zu City",
  me: ADA,
  resident: true,
  roles: [],
  residents: [ADA, BOB, SAEL],
  holders: { coordinator: [ADA, BOB], curator: [SAEL], inviter: [] },
  terms: [],
  loaded: true,
  ...over,
});

function fakeDelegatedHost(
  platform: string,
  saelReplies = [{ id: "rp-1", postId: "p-1", authorName: "Fan", authorHandle: "@fan", text: "Great thread!", at: NOW - 1_000 }],
) {
  const calls: { call: string; input: ValueMap }[] = [];
  const jobs: ValueMap[] = [];
  const repliesSent: ValueMap[] = [];
  let seq = 0;

  return {
    calls,
    jobs,
    repliesSent,
    service: async (call: string, input: ValueMap): Promise<ValueMap> => {
      calls.push({ call, input });
      if (call === "state") {
        return {
          on: false,
          broken: false,
          authKind: "oauth",
          queued: jobs.filter((j) => j.status === "queued").length,
          accounts: [
            {
              id: "x-longevity",
              handle: "longevity_org",
              name: "Longevity",
              owner: "delegated",
              holder: ADA,
              broken: false,
            },
          ],
        };
      }
      if (call === "publish") {
        seq += 1;
        return { items: [{ id: `pub-${seq}`, url: `https://${platform}.example/${seq}` }] };
      }
      if (call === "schedule") {
        jobs.push({
          id: String(input.id),
          runAt: Number(input.runAt),
          preview: "",
          status: "queued",
          account: String(input.account),
          owner: String(input.owner),
          holder: String(input.holder),
          handle: "longevity_org",
          posts: input.posts as ValueMap[],
        });
        return { id: String(input.id), runAt: Number(input.runAt) };
      }
      if (call === "queue") {
        return { jobs };
      }
      if (call === "replies") {
        return { items: saelReplies, syncedAt: NOW };
      }
      if (call === "reply") {
        repliesSent.push(input);
        return { id: "sent-rp-1", url: `https://${platform}.example/reply/1` };
      }
      return {};
    },
  };
}

test("socialGrantsUnit is order-invariant, retracts on tombstone, and resolveSocialGrants rejects spoofs", async () => {
  const unit = socialGrantsUnit(CITY);
  const kAda = grantKey("x", ADA, "x-longevity");
  const kCity = grantKey("x", CITY, "x-city");

  const adaDev = start(postApp, { me: ADA, city: CITY, residents: [ADA, BOB, SAEL], now: NOW });
  adaDev.seed(ADA, {
    type: SOCIAL_GRANT_TYPE,
    key: kAda,
    to: CITY,
    at: NOW,
    body: {
      platform: "x",
      holder: ADA,
      account: "x-longevity",
      handle: "longevity_org",
      shared: true,
      members: [SAEL],
      roles: [],
    },
  });
  adaDev.seed(MALLORY, {
    type: SOCIAL_GRANT_TYPE,
    key: kAda,
    to: CITY,
    at: NOW + 100,
    body: {
      platform: "x",
      holder: ADA,
      account: "x-longevity",
      shared: true,
      members: [MALLORY],
      roles: [],
    },
  });
  adaDev.seed(ADA, {
    type: SOCIAL_GRANT_TYPE,
    key: "wrong-key",
    to: CITY,
    at: NOW + 200,
    body: {
      platform: "x",
      holder: ADA,
      account: "x-longevity",
      shared: true,
      members: [MALLORY],
      roles: [],
    },
  });
  adaDev.seed(ADA, {
    type: SOCIAL_GRANT_TYPE,
    key: kCity,
    to: CITY,
    at: NOW + 10,
    body: {
      platform: "x",
      holder: CITY,
      account: "x-city",
      shared: true,
      members: [SAEL],
      roles: [],
    },
  });
  adaDev.seed(ADA, { type: "notice/post", key: "other", to: CITY, at: NOW, body: { text: "unrelated" } });
  await adaDev.settle();

  const beforeRevokeAll = await adaDev.ctx.store.query({ to: CITY });
  const beforeView = checkUnit(
    unit,
    beforeRevokeAll.filter((r) => r.header.type === SOCIAL_GRANT_TYPE),
    beforeRevokeAll.filter((r) => r.header.type !== SOCIAL_GRANT_TYPE),
  );
  expect(resolveSocialGrants(beforeView, baseCityView())).toEqual([
    expect.objectContaining({
      platform: "x",
      holder: CITY,
      account: "x-city",
      shared: true,
      members: [SAEL],
      by: ADA,
    }),
    expect.objectContaining({
      platform: "x",
      holder: ADA,
      account: "x-longevity",
      shared: true,
      members: [SAEL],
      by: ADA,
    }),
  ]);

  adaDev.seed(BOB, {
    type: SOCIAL_GRANT_TYPE,
    key: kCity,
    to: CITY,
    at: NOW + 20,
    body: {
      platform: "x",
      holder: CITY,
      account: "x-city",
      shared: false,
      members: [],
      roles: [],
    },
  });
  await adaDev.ctx.store.remove({ type: SOCIAL_GRANT_TYPE, key: kAda, to: CITY });
  await adaDev.settle();

  const afterAll = await adaDev.ctx.store.query({ to: CITY, all: true });
  const afterView = checkUnit(
    unit,
    afterAll.filter((r) => r.header.type === SOCIAL_GRANT_TYPE),
    afterAll.filter((r) => r.header.type !== SOCIAL_GRANT_TYPE),
  );
  expect(resolveSocialGrants(afterView, baseCityView())).toEqual([]);
});

test("offline grant write and revoke complete immediately with pending=true when host hangs", async () => {
  const dev = start(postApp, {
    me: ADA,
    city: CITY,
    roles: ["coordinator"],
    residents: [ADA, SAEL],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  dev.office("curator", [SAEL]);
  const model = drivePost(dev.model<PostModel>("post"));
  await dev.settle();

  await model.setAccountGrant({
    platform: "x",
    owner: "me",
    account: "x-longevity",
    handle: "longevity_org",
    name: "Longevity",
    shared: true,
    members: [SAEL],
    roles: ["curator"],
  });

  const snapAfterSave = model.sources.studio.getSnapshot();
  expect(snapAfterSave.residents).toEqual([ADA, SAEL]);
  expect(snapAfterSave.holders?.curator).toEqual([SAEL]);
  expect(snapAfterSave.grants).toEqual([
    expect.objectContaining({
      platform: "x",
      holder: ADA,
      account: "x-longevity",
      handle: "longevity_org",
      shared: true,
      members: [SAEL],
      roles: ["curator"],
      pending: true,
    }),
  ]);

  await model.revokeAccountGrant({
    platform: "x",
    owner: "me",
    id: "x-longevity",
  });
  expect(model.sources.studio.getSnapshot().grants).toEqual([]);

  await expect(
    model.setAccountGrant({
      platform: "x",
      owner: "delegated",
      account: "x-longevity",
      shared: true,
      members: [SAEL],
      roles: [],
    }),
  ).rejects.toThrow();

  await expect(
    model.setAccountGrant({
      platform: "x",
      owner: "me",
      account: "x-longevity",
      shared: true,
      members: [],
      roles: [],
    }),
  ).rejects.toThrow();
});

test("delegated operator skips auto-selection in defaultTargets, publishes, schedules, reads back, and replies with holder", async () => {
  const xHost = fakeDelegatedHost("x");
  const dev = start(postApp, {
    me: SAEL,
    city: CITY,
    residents: [ADA, SAEL],
    now: NOW,
    services: { x: xHost.service },
  });
  const model = drivePost(dev.model<PostModel>("post"));
  await dev.settle();
  await model.refreshConnections();

  const initialSnap = model.sources.studio.getSnapshot();
  const initialDraft = initialSnap.drafts[0];
  expect(initialDraft?.targets).toEqual([]);
  const xPlatform = initialSnap.platforms.find((p) => p.platform === "x");
  expect(xPlatform?.accounts).toEqual([
    expect.objectContaining({
      id: "x-longevity",
      handle: "longevity_org",
      owner: "delegated",
      holder: ADA,
      broken: false,
    }),
  ]);

  await expect(model.startPlatformAuth("x", "delegated")).rejects.toThrow();
  await expect(model.disconnectPlatform("x", { owner: "delegated", id: "x-longevity", holder: ADA })).rejects.toThrow();

  const pubDraftId = await model.createDraft("Hello from delegated X");
  const pubDraft = model.sources.studio.getSnapshot().drafts.find((d) => d.id === pubDraftId);
  expect(pubDraft).toBeDefined();
  await model.saveDraft({
    ...(pubDraft as NonNullable<typeof pubDraft>),
    targets: [{ platform: "x", owner: "delegated", holder: ADA, account: "x-longevity" }],
  });
  const pubResult = await model.publishDraft({ draftId: pubDraftId });
  expect(pubResult).toMatchObject({ sentCount: 1, errors: [] });
  expect(xHost.calls.find((c) => c.call === "publish")?.input).toMatchObject({
    owner: "delegated",
    holder: ADA,
    account: "x-longevity",
  });
  const noteAfterPublish = model.sources.studio.getSnapshot().posted[0];
  expect(noteAfterPublish?.by).toBe(SAEL);
  expect(noteAfterPublish?.receipts).toEqual([
    expect.objectContaining({
      platform: "x",
      owner: "delegated",
      holder: ADA,
      handle: "longevity_org",
    }),
  ]);

  dev.tick(1_000);
  const schedDraftId = await model.createDraft("Scheduled via longevity");
  const schedDraft = model.sources.studio.getSnapshot().drafts.find((d) => d.id === schedDraftId);
  await model.saveDraft({
    ...(schedDraft as NonNullable<typeof schedDraft>),
    targets: [{ platform: "x", owner: "delegated", holder: ADA, account: "x-longevity" }],
  });
  await model.scheduleDraft({ draftId: schedDraftId, runAt: NOW + 60_000 });
  expect(xHost.calls.find((c) => c.call === "schedule")?.input).toMatchObject({
    id: schedDraftId,
    owner: "delegated",
    holder: ADA,
    account: "x-longevity",
  });

  xHost.jobs[0] = {
    ...xHost.jobs[0],
    status: "sent",
    items: [{ id: "sched-tweet-1", url: "https://x.example/sched-tweet-1" }],
  };
  dev.tick(65_000);
  await model.refreshConnections();
  await dev.settle();
  const afterReadBack = model.sources.studio.getSnapshot();
  expect(afterReadBack.drafts.find((d) => d.id === schedDraftId)).toBeUndefined();
  expect(afterReadBack.posted[0]?.receipts).toEqual([
    expect.objectContaining({
      platform: "x",
      id: "sched-tweet-1",
      owner: "delegated",
      holder: ADA,
      handle: "longevity_org",
    }),
  ]);

  await model.refreshReplies({ force: true });
  expect(xHost.calls.find((c) => c.call === "replies")?.input).toMatchObject({
    owner: "delegated",
    holder: ADA,
    account: "x-longevity",
  });
  const reply = model.sources.studio.getSnapshot().replies[0];
  expect(reply).toMatchObject({
    platform: "x",
    owner: "delegated",
    holder: ADA,
    account: "x-longevity",
  });
  await model.sendReply(reply as NonNullable<typeof reply>, "Appreciate it!");
  expect(xHost.repliesSent[0]).toMatchObject({
    owner: "delegated",
    holder: ADA,
    account: "x-longevity",
    replyToId: "rp-1",
    text: "Appreciate it!",
  });
});

test("delegated social grant naming did:seat transfers members to claimer after seat/claim", async () => {
  const secret = new Uint8Array(32).fill(9);
  const dev = start(postApp, { me: ADA, city: CITY, roles: ["coordinator"], residents: [ADA], now: NOW });
  const model = drivePost(dev.model<PostModel>("post"));
  dev.seed(ADA, {
    type: INVITE_TYPE,
    key: seatInviteKey("sael"),
    to: CITY,
    at: NOW,
    body: { hash: sha256(secret), seat: seatLock(secret), until: NOW + 86_400_000 },
  });
  const invCid = String(dev.records(INVITE_TYPE)[0]?.cid);
  const standIn = seatDid(invCid);
  await dev.settle();

  expect(model.sources.studio.getSnapshot().residents).toContain(standIn);
  await model.setAccountGrant({
    platform: "x",
    owner: "me",
    account: "x-longevity",
    handle: "longevity_org",
    shared: true,
    members: [standIn],
    roles: [],
  });
  await dev.settle();
  expect(model.sources.studio.getSnapshot().grants?.[0]?.members).toEqual([standIn]);

  dev.seed(SAEL, {
    type: SEAT_CLAIM_TYPE,
    key: invCid,
    to: CITY,
    at: NOW + 1_000,
    body: { code: claimCode(secret) },
  });
  await dev.settle();

  expect(model.sources.studio.getSnapshot().grants?.[0]?.members).toEqual([SAEL]);
  dev.dispose();
});
