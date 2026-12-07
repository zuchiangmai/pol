import { checkUnit } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { parseSocialEntity, resolveSocialEntities, SOCIAL_ENTITY_TYPE } from "@pol/contract/svc/social";
import type { ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { entityViews, liveScope, scopeDrafts, scopeReplies, scopeTargets } from "../src/entities.ts";
import * as postApp from "../src/index.ts";
import type { PlatformStatus, PostDraft, PostModel, ReplyEntry, SocialAccount } from "../src/model.ts";
import { socialEntitiesUnit } from "../src/units.ts";
import { drivePost } from "./cmd-driver.ts";

const NOW = Date.UTC(2026, 11, 4, 4, 0, 0);
const CITY = "did:zu:city";
const ADA = "did:zu:ada";
const SAEL = "did:zu:sael";
const MALLORY = "did:zu:mallory";

const entityBody = (
  name: string,
  since: number,
  accounts: readonly { platform: string; account: string }[],
  removed = false,
): ValueMap => ({
  name,
  since,
  accounts: accounts.map((a) => ({ platform: a.platform, account: a.account })),
  ...(removed ? { removed: true } : {}),
});

test("a social/entity body keeps a name, a start, and at most one account per platform", () => {
  expect(
    parseSocialEntity({
      name: "  Longevity ",
      since: 5,
      accounts: [
        { platform: "x", account: "a" },
        { platform: "x", account: "b" },
      ],
    }),
  ).toEqual({
    name: "Longevity",
    since: 5,
    accounts: [{ platform: "x", account: "a" }],
    removed: false,
  });
  expect(parseSocialEntity({ name: "", since: 5, accounts: [] })).toBeUndefined();
  expect(parseSocialEntity({ name: "A", since: -1, accounts: [] })).toBeUndefined();
  expect(parseSocialEntity({ name: "A", since: 1, accounts: [{ platform: "myspace", account: "a" }] })).toBeUndefined();
  expect(parseSocialEntity({ name: "x".repeat(41), since: 1, accounts: [] })).toBeUndefined();
});

test("socialEntitiesUnit is order-invariant, and only coordinators' newest versions count, peers in the order they were made", async () => {
  const dev = start(postApp, { me: ADA, city: CITY, roles: ["coordinator"], residents: [ADA, SAEL], now: NOW });
  dev.seed(ADA, {
    type: SOCIAL_ENTITY_TYPE,
    key: "e-long",
    to: CITY,
    at: NOW,
    body: entityBody("Longevity", NOW, [{ platform: "x", account: "x-long" }]),
  });
  dev.seed(ADA, {
    type: SOCIAL_ENTITY_TYPE,
    key: "e-city",
    to: CITY,
    at: NOW + 5,
    body: entityBody("4seas", NOW - 1000, [
      { platform: "x", account: "x-city" },
      { platform: "ins", account: "ins-city" },
    ]),
  });
  dev.seed(MALLORY, {
    type: SOCIAL_ENTITY_TYPE,
    key: "e-long",
    to: CITY,
    at: NOW + 50,
    body: entityBody("Hijacked", NOW, [{ platform: "x", account: "x-city" }]),
  });
  dev.seed(ADA, { type: SOCIAL_ENTITY_TYPE, key: "e-old", to: CITY, at: NOW + 10, body: entityBody("Old", NOW - 5000, [], true) });
  dev.seed(ADA, {
    type: SOCIAL_ENTITY_TYPE,
    key: "e-late",
    to: CITY,
    at: NOW + 20,
    body: entityBody("Late", NOW + 20, [{ platform: "x", account: "x-city" }]),
  });
  dev.seed(ADA, { type: "notice/post", key: "other", to: CITY, at: NOW, body: { text: "unrelated" } });
  await dev.settle();

  const held = await dev.ctx.store.query({ to: CITY });
  const versions = checkUnit(
    socialEntitiesUnit(CITY),
    held.filter((r) => r.header.type === SOCIAL_ENTITY_TYPE),
    held.filter((r) => r.header.type !== SOCIAL_ENTITY_TYPE),
  );
  const resolved = resolveSocialEntities(versions, (did) => did === ADA);
  expect(resolved.map((e) => [e.key, e.name, e.accounts.map((a) => a.account)])).toEqual([
    ["e-city", "4seas", ["x-city", "ins-city"]],
    ["e-long", "Longevity", ["x-long"]],
    ["e-late", "Late", []],
  ]);

  const model = drivePost(dev.model<PostModel>("post"));
  await dev.settle();
  expect(model.sources.studio.getSnapshot().entities?.map((e) => e.key)).toEqual(["e-city", "e-long", "e-late"]);
});

const acct = (platform: SocialAccount["platform"], id: string, owner: SocialAccount["owner"], broken = false): SocialAccount => ({
  platform,
  id,
  handle: id,
  name: id,
  owner,
  broken,
});

const status = (platform: PlatformStatus["platform"], accounts: readonly SocialAccount[]): PlatformStatus => ({
  platform,
  available: true,
  known: true,
  connected: accounts.length > 0,
  broken: false,
  authKind: "oauth",
  queued: 0,
  accounts,
});

const draft = (id: string, targets: PostDraft["targets"], outcomes?: PostDraft["outcomes"]): PostDraft => ({
  id,
  segments: [{ id: `${id}-s`, text: id, media: [] }],
  targets,
  channel: "zuzalu",
  insDark: false,
  insTheme: "paper",
  insCover: true,
  insFrame: "matte",
  xNumbered: false,
  caption: "",
  tag: "",
  pinned: false,
  updatedAt: NOW,
  ...(outcomes ? { outcomes } : {}),
});

const reply = (
  uid: string,
  platform: ReplyEntry["platform"],
  owner: NonNullable<ReplyEntry["owner"]>,
  account: string,
  answered = false,
): ReplyEntry => ({
  uid,
  platform,
  owner,
  account,
  id: uid,
  postId: "p",
  authorName: "Fan",
  authorHandle: "@fan",
  text: "hi",
  at: NOW,
  ...(answered ? { repliedText: "thanks" } : {}),
});

test("each entity shows its own accounts and what waits on them; drafts, replies, and new drafts follow the chosen entity", () => {
  const platforms = [
    status("x", [acct("x", "x-me", "me"), acct("x", "x-city", "city"), acct("x", "x-long", "city")]),
    status("ins", [acct("ins", "ins-city", "city", true)]),
  ];
  const entities = [
    {
      key: "e-city",
      name: "4seas",
      since: 1,
      accounts: [
        { platform: "x", account: "x-city" },
        { platform: "ins", account: "ins-city" },
      ],
      by: ADA,
      at: 1,
      pending: false,
    },
    { key: "e-long", name: "Longevity", since: 2, accounts: [{ platform: "x", account: "x-long" }], by: ADA, at: 2, pending: false },
    { key: "e-none", name: "Nobody's", since: 3, accounts: [{ platform: "fb", account: "fb-gone" }], by: ADA, at: 3, pending: false },
  ] as const;
  const drafts = [
    draft("d-me", [{ platform: "x", owner: "me", account: "x-me" }]),
    draft(
      "d-city",
      [{ platform: "x", owner: "city", account: "x-city" }],
      [{ platform: "x", owner: "city", account: "x-city", state: "partial", sent: 1, total: 2 }],
    ),
    draft("d-long", [{ platform: "x", owner: "city", account: "x-long" }]),
    draft("d-empty", []),
  ];
  const replies = [
    reply("r1", "x", "city", "x-long"),
    reply("r2", "x", "city", "x-long"),
    reply("r3", "x", "city", "x-long", true),
    reply("r4", "x", "me", "x-me"),
  ];

  const views = entityViews(entities, platforms, drafts, replies);
  expect(views.map((v) => [v.entity.name, v.accounts.map((a) => a.id), v.waiting, v.broken])).toEqual([
    ["4seas", ["x-city", "ins-city"], 1, true],
    ["Longevity", ["x-long"], 2, false],
  ]);

  expect(liveScope("entity:e-none", views)).toBe("");
  expect(liveScope("entity:e-long", views)).toBe("entity:e-long");
  expect(scopeDrafts("entity:e-long", views, platforms, drafts).map((d) => d.id)).toEqual(["d-long"]);
  expect(scopeDrafts("me", views, platforms, drafts).map((d) => d.id)).toEqual(["d-me", "d-empty"]);
  expect(scopeDrafts("", views, platforms, drafts)).toBe(drafts);
  expect(scopeReplies("entity:e-long", views, platforms, replies).map((r) => r.uid)).toEqual(["r1", "r2", "r3"]);
  expect(scopeReplies("me", views, platforms, replies).map((r) => r.uid)).toEqual(["r4"]);
  expect(scopeTargets("entity:e-city", views)).toEqual([{ platform: "x", owner: "city", account: "x-city" }]);
  expect(scopeTargets("me", views)).toBeUndefined();
  expect(entityViews([], platforms, drafts, replies)).toEqual([]);
});

test("a draft made while writing as an entity goes to that entity's accounts, offline", async () => {
  const dev = start(postApp, { me: ADA, city: CITY, residents: [ADA], now: NOW, offline: true });
  const model = drivePost(dev.model<PostModel>("post"));
  await dev.settle();
  const id = await model.createDraft("hi", undefined, [{ platform: "x", owner: "city", account: "x-long" }]);
  expect(model.sources.studio.getSnapshot().drafts.find((d) => d.id === id)?.targets).toEqual([
    { platform: "x", owner: "city", account: "x-long" },
  ]);
});
