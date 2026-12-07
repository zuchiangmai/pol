import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterEach, expect, test } from "vitest";
import { DONE_PER_ASKER, fileAccountCreds, fileQueueStore, markBroken, type ScheduledJob, type SocialCred } from "../src/store.ts";

const CITY = "city";
const T0 = 1_800_000_000_000;
const ASKERS = ["did:zu:ada", "did:zu:bob", "did:zu:cyd"] as const;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const job = (by: string, n: number, status: ScheduledJob["status"]): ScheduledJob => ({
  id: `j${n}`,
  platform: "bsky",
  by,
  runAt: T0 + n,
  posts: [{ text: "x" }],
  preview: "x",
  status,
  createdAt: T0,
});

const countArb = fc.oneof(
  fc.integer({ min: 0, max: 30 }),
  fc.integer({ min: DONE_PER_ASKER - 5, max: DONE_PER_ASKER + 40 }),
  fc.integer({ min: 300, max: 450 }),
);

test("each asker keeps their newest finished jobs up to their own cap and every job still waiting, however many jobs the others have finished (fix 07446a926)", () => {
  fc.assert(
    fc.property(
      fc.tuple(countArb, countArb, countArb),
      fc.tuple(fc.nat({ max: 4 }), fc.nat({ max: 4 }), fc.nat({ max: 4 })),
      (done, queued) => {
        const root = mkdtempSync(join(tmpdir(), "pol-social-prop-"));
        dirs.push(root);
        const held: ScheduledJob[] = [];
        let n = 0;
        const rounds = Math.max(...done);
        for (let round = 0; round < rounds; round++) {
          ASKERS.forEach((by, i) => {
            if (round < (done[i] as number)) held.push(job(by, n++, round % 3 === 0 ? "failed" : "sent"));
          });
        }
        ASKERS.forEach((by, i) => {
          for (let k = 0; k < (queued[i] as number); k++) held.push(job(by, n++, "queued"));
        });
        mkdirSync(join(root, "social", CITY), { recursive: true });
        writeFileSync(join(root, "social", CITY, "queue.json"), JSON.stringify(held));
        const queue = fileQueueStore(root, CITY);
        queue.upsert(job(ASKERS[0], n++, "queued"));
        ASKERS.forEach((by, i) => {
          const mine = held.filter((entry) => entry.by === by);
          const finished = mine.filter((entry) => entry.status !== "queued").sort((a, b) => b.runAt - a.runAt);
          const listed = queue.list("bsky", by);
          const kept = listed.filter((entry) => entry.status !== "queued").map((entry) => entry.id);
          expect(kept.sort()).toEqual(
            finished
              .slice(0, DONE_PER_ASKER)
              .map((entry) => entry.id)
              .sort(),
          );
          expect(queue.countQueued("bsky", by)).toBe((queued[i] as number) + (i === 0 ? 1 : 0));
        });
      },
    ),
    { numRuns: 20 },
  );
});

const HOLDER = "did:zu:ada";
const tokenArb = fc.constantFrom("token-1", "token-2", "token-3");
const credOf = (token: string, broken: boolean): SocialCred => ({
  token,
  refreshToken: `refresh-${token}`,
  account: { id: "acct", handle: "ada", name: "Ada" },
  at: T0,
  broken,
});

test("marking a sign-in as gone never puts the failed token back over a newer one and never invents an account: only the credential still holding the failed token becomes broken (fix 4637eaeb8)", () => {
  fc.assert(
    fc.property(fc.option(fc.record({ token: tokenArb, broken: fc.boolean() }), { nil: undefined }), tokenArb, (held, failed) => {
      const root = mkdtempSync(join(tmpdir(), "pol-social-prop-"));
      dirs.push(root);
      const creds = fileAccountCreds(root, CITY);
      if (held) creds.write("x", HOLDER, credOf(held.token, held.broken));
      markBroken(creds, "x", HOLDER, credOf(failed, false));
      const stored = creds.read("x", HOLDER, "acct");
      if (!held) {
        expect(stored).toBeUndefined();
        return;
      }
      expect(stored?.token).toBe(held.token);
      expect(stored?.refreshToken).toBe(`refresh-${held.token}`);
      expect(stored?.broken).toBe(held.broken || held.token === failed);
    }),
    { numRuns: 40 },
  );
});
