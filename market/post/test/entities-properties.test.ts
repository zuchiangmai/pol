import fc from "fast-check";
import { expect, test } from "vitest";
import { entityViews, mineWaiting } from "../src/entities.ts";
import type { PlatformStatus, PostEntity, ReplyEntry, SocialAccount } from "../src/model.ts";
import { hydrateReplyCache, storedReplyCache } from "../src/pod-store.ts";

const account = (id: string, owner: SocialAccount["owner"]): SocialAccount => ({
  platform: "x",
  id,
  handle: id,
  name: id,
  owner,
  broken: false,
});

const platforms: readonly PlatformStatus[] = [
  {
    platform: "x",
    available: true,
    known: true,
    connected: true,
    broken: false,
    authKind: "oauth2",
    queued: 0,
    accounts: [account("mine", "me"), account("lab", "city"), account("desk", "city")],
  },
];

const entity = (key: string, of: string): PostEntity => ({
  key,
  name: key,
  since: 1,
  accounts: [{ platform: "x", account: of }],
  by: "did:zu:ada",
  at: 1,
  pending: false,
});
const entities = [entity("lab", "lab"), entity("desk", "desk")];

const seedArb = fc.record({
  to: fc.constantFrom("mine", "me", "lab", "desk"),
  answered: fc.boolean(),
  opened: fc.boolean(),
  at: fc.nat({ max: 50 }),
});

const replyOf = (seed: { to: string; answered: boolean; opened: boolean; at: number }, i: number): ReplyEntry => ({
  uid: `x:${seed.to}:${i}`,
  platform: "x",
  ...(seed.to === "mine" ? {} : seed.to === "me" ? { owner: "me" as const } : { owner: "city" as const, account: seed.to }),
  id: `r${i}`,
  postId: `p${i}`,
  authorName: "Guest",
  authorHandle: "guest",
  text: `reply ${i}`,
  at: seed.at,
  ...(seed.answered ? { repliedText: "thanks", repliedAt: seed.at + 1 } : {}),
  ...(seed.opened ? { seenAt: seed.at + 2 } : {}),
});

test("what waits on one's own accounts and on each entity counts only replies neither answered nor opened, so opening one never leaves it counted (fix a6cc6546c)", () => {
  fc.assert(
    fc.property(fc.array(seedArb, { maxLength: 14 }), fc.array(fc.boolean(), { minLength: 14, maxLength: 14 }), (seeds, open) => {
      const waits = (list: readonly (typeof seeds)[number][], to: readonly string[]): number =>
        list.filter((seed) => to.includes(seed.to) && !seed.answered && !seed.opened).length;
      const count = (list: readonly (typeof seeds)[number][]) => {
        const replies = list.map(replyOf);
        const views = entityViews(entities, platforms, [], replies);
        return [mineWaiting(platforms, [], replies), ...views.map((v) => v.waiting)];
      };
      expect(count(seeds)).toEqual([waits(seeds, ["mine", "me"]), waits(seeds, ["lab"]), waits(seeds, ["desk"])]);
      const opened = seeds.map((seed, i) => (open[i] === true ? { ...seed, opened: true } : seed));
      const lowered = count(opened);
      count(seeds).forEach((before, k) => {
        expect(lowered[k]).toBeLessThanOrEqual(before);
      });
      expect(count(seeds.map((seed) => ({ ...seed, opened: true })))).toEqual([0, 0, 0]);
    }),
    { numRuns: 200 },
  );
});

test("when a reply was opened survives the device's reply cache, so what waits is the same after it is read back (fix a6cc6546c)", () => {
  fc.assert(
    fc.property(fc.array(seedArb, { maxLength: 14 }), (seeds) => {
      const replies = seeds.map(replyOf);
      const back = hydrateReplyCache(storedReplyCache(replies)).items;
      const byUid = new Map(back.map((r) => [r.uid, r]));
      for (const r of replies) expect(byUid.get(r.uid)).toEqual(r);
      expect(mineWaiting(platforms, [], back)).toBe(mineWaiting(platforms, [], replies));
    }),
    { numRuns: 200 },
  );
});
