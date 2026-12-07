import fc from "fast-check";
import { expect, test } from "vitest";
import type { DraftTarget, PostDraft, TargetOutcome } from "../src/model.ts";
import { cleanDraft, DraftSchema, hydrateDraft, storedDraft } from "../src/pod-store.ts";

const NOW = Date.UTC(2026, 10, 27, 4, 0, 0);

const POOL: readonly DraftTarget[] = [
  { platform: "x", owner: "me", account: "x-ada" },
  { platform: "x", owner: "city", account: "x-zu" },
  { platform: "bsky", owner: "me", account: "ada.bsky.social" },
  { platform: "ins", owner: "delegated", holder: "did:zu:sael", account: "ig-lab" },
];

const outcomeArb = fc.record(
  {
    state: fc.constantFrom<TargetOutcome["state"]>("undelivered", "missed", "failed", "partial"),
    error: fc.string({ minLength: 1, maxLength: 20 }),
    sent: fc.nat({ max: 25 }),
    total: fc.nat({ max: 25 }),
    lastId: fc.string({ unit: fc.constantFrom("1", "7", "a", "-"), minLength: 1, maxLength: 24 }),
  },
  { requiredKeys: ["state"] },
);

const draftArb = fc.record({
  picked: fc.array(fc.option(outcomeArb, { nil: undefined }), { minLength: POOL.length, maxLength: POOL.length }),
  chosen: fc.array(fc.boolean(), { minLength: POOL.length, maxLength: POOL.length }),
  text: fc.string({ maxLength: 40 }),
  scheduledAt: fc.option(fc.integer({ min: NOW, max: NOW + 86_400_000 }), { nil: undefined }),
  submitted: fc.option(fc.boolean(), { nil: undefined }),
  withdrawn: fc.boolean(),
});

test("a draft kept on the device and read back is the draft as cleaned: its schedule, whether it was submitted or withdrawn, and where each stopped account's thread got to (fix 143979aca, 8e2de786f, 7f49f77ae)", () => {
  fc.assert(
    fc.property(draftArb, (seed) => {
      const targets = POOL.filter((_, i) => seed.chosen[i] === true);
      const outcomes = POOL.flatMap((target, i): TargetOutcome[] => {
        const stopped = seed.picked[i];
        return seed.chosen[i] === true && stopped !== undefined ? [{ ...target, ...stopped }] : [];
      });
      const draft: PostDraft = {
        id: "draft-1",
        segments: [{ id: "draft-1-s0", text: seed.text, media: [] }],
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
        ...(seed.scheduledAt === undefined ? {} : { scheduledAt: seed.scheduledAt }),
        ...(outcomes.length > 0 ? { outcomes } : {}),
        ...(seed.submitted === undefined ? {} : { submitted: seed.submitted }),
        ...(seed.withdrawn ? { withdrawn: true } : {}),
      };
      const clean = cleanDraft(draft, NOW);
      expect(clean).toEqual(draft);
      expect(cleanDraft(clean, NOW)).toEqual(clean);
      const kept = storedDraft(clean);
      expect(DraftSchema.is(kept)).toBe(true);
      expect(hydrateDraft(kept)).toEqual(clean);
    }),
    { numRuns: 200 },
  );
});
