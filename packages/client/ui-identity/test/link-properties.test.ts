import { newLoginCode } from "@pol/zu";
import fc from "fast-check";
import { expect, test } from "vitest";
import { type GiveEnv, giver, postSealedWithRetry } from "../src/link.ts";

type Outcome =
  | { readonly kind: "ok" }
  | { readonly kind: "down" }
  | { readonly kind: "status"; readonly status: number; readonly retryAfter: string | undefined };

const BACKOFF = [600, 1400, 2800];
const retryable = (outcome: Outcome): boolean =>
  outcome.kind === "down" || (outcome.kind === "status" && (outcome.status === 408 || outcome.status === 429 || outcome.status >= 500));

const outcomeArb: fc.Arbitrary<Outcome> = fc.oneof(
  fc.constant({ kind: "ok" as const }),
  fc.constant({ kind: "down" as const }),
  fc.record({
    kind: fc.constant("status" as const),
    status: fc.constantFrom(400, 403, 404, 408, 409, 413, 429, 500, 502, 503, 504),
    retryAfter: fc.option(fc.constantFrom("0", "0.05", "1", "2.5", "30", "-1", "soon", ""), { nil: undefined }),
  }),
);

test("a sealed key is posted again only after a relay blip, at most four times with each wait between 200 ms and 4 s, and what the last answer was is what the caller hears (fix 2be9ef21e)", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(outcomeArb, { minLength: 1, maxLength: 5 }),
      fc.uint8Array({ minLength: 1, maxLength: 24 }),
      async (script, sealed) => {
        const before = new Uint8Array(sealed);
        const down = new Error("network down");
        const seen: Outcome[] = [];
        const waits: number[] = [];
        const fetchOf = async (_url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
          const outcome = script[Math.min(seen.length, script.length - 1)] ?? { kind: "ok" };
          seen.push(outcome);
          expect(init?.method).toBe("POST");
          expect(init?.body).toEqual(before);
          if (outcome.kind === "down") throw down;
          if (outcome.kind === "ok") return new Response(null, { status: 204 });
          return new Response(null, {
            status: outcome.status,
            headers: outcome.retryAfter === undefined ? {} : { "retry-after": outcome.retryAfter },
          });
        };
        const settled = await postSealedWithRetry("https://city.test/room", sealed, {
          fetch: fetchOf,
          sleep: async (ms) => void waits.push(ms),
        }).then(
          () => undefined,
          (err: unknown) => err,
        );

        expect(sealed).toEqual(before);
        expect(seen.length).toBeGreaterThanOrEqual(1);
        expect(seen.length).toBeLessThanOrEqual(BACKOFF.length + 1);
        expect(waits).toHaveLength(seen.length - 1);
        const last = seen[seen.length - 1];
        if (!last) throw new Error("no attempt");
        if (retryable(last)) expect(seen).toHaveLength(BACKOFF.length + 1);
        seen.slice(0, -1).forEach((outcome, i) => {
          expect(retryable(outcome)).toBe(true);
          const secs = outcome.kind === "status" && outcome.retryAfter ? Number(outcome.retryAfter.trim()) : Number.NaN;
          const asked = Number.isFinite(secs) && secs >= 0 ? Math.min(4000, Math.max(200, Math.round(secs * 1000))) : undefined;
          expect(waits[i]).toBe(asked ?? BACKOFF[i]);
          expect(waits[i]).toBeGreaterThanOrEqual(200);
          expect(waits[i]).toBeLessThanOrEqual(4000);
        });
        if (last.kind === "ok") expect(settled).toBeUndefined();
        else if (last.kind === "down") expect(settled).toBe(down);
        else if (last.status === 409) expect(String(settled)).toMatch(/used already/);
        else expect(String(settled)).toContain(`the relay answered ${last.status}`);
      },
    ),
    { numRuns: 200 },
  );
});

const settle = async (done: () => boolean): Promise<void> => {
  for (let i = 0; i < 2000 && !done(); i++) await new Promise((resolve) => setImmediate(resolve));
};

test("a key the relay did not take stays ready to send again: every later 允许 posts the same sealed bytes until the relay takes them or says the code was used, and only then are they wiped (fix 2be9ef21e)", async () => {
  const code = (await newLoginCode("https://city.test")).url;
  const whyArb = fc.constantFrom("the relay answered 500", "the relay answered 429", "the relay answered 503", "Failed to fetch");
  await fc.assert(
    fc.asyncProperty(fc.array(whyArb, { maxLength: 4 }), fc.boolean(), async (failures, used) => {
      const posted: { readonly room: string; readonly bytes: Uint8Array; readonly live: Uint8Array }[] = [];
      const env: GiveEnv = {
        held: async () => ({ did: "did:zu:x", secret: new Uint8Array(32).fill(7) }),
        name: async () => undefined,
        cityOf: async () => undefined,
        post: async (room, sealed) => {
          const why = failures[posted.length];
          posted.push({ room, bytes: new Uint8Array(sealed), live: sealed });
          if (why !== undefined) throw new Error(why);
          if (used) throw new Error("this code was used already");
        },
      };
      const giving = giver(env);
      const leave = giving.start(code);
      await settle(() => giving.giving.getSnapshot().step !== "reading");
      expect(giving.giving.getSnapshot().step).toBe("confirm");

      for (const [i, why] of failures.entries()) {
        await giving.allow();
        expect(posted).toHaveLength(i + 1);
        expect(giving.giving.getSnapshot()).toEqual({ step: "failed", why, answered: true });
      }
      await giving.allow();
      expect(posted).toHaveLength(failures.length + 1);
      const at = giving.giving.getSnapshot();
      if (used) expect(at).toEqual({ step: "used" });
      else expect(at).toMatchObject({ step: "sent", number: expect.stringMatching(/^\d{3} \d{3}$/) });

      const first = posted[0];
      if (!first) throw new Error("nothing posted");
      expect(first.bytes.some((byte) => byte !== 0)).toBe(true);
      for (const post of posted) {
        expect(post.room).toBe(first.room);
        expect(post.bytes).toEqual(first.bytes);
        expect(post.live.every((byte) => byte === 0)).toBe(true);
      }
      await giving.allow();
      expect(posted).toHaveLength(failures.length + 1);
      leave();
    }),
    { numRuns: 25 },
  );
});
