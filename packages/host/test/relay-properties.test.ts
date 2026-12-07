import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { Relay } from "../src/relay.ts";

const LIMITS = { maxRooms: 4, maxBytes: 40, perClient: 2 };
const ROOMS = Array.from({ length: 10 }, (_, i) => `room-${i}`);
const CLIENTS = ["a", "b", "c"] as const;

type Step =
  | { readonly op: "put"; readonly room: string; readonly size: number; readonly client: string }
  | { readonly op: "get"; readonly room: string };

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 3,
    arbitrary: fc.record({
      op: fc.constant("put" as const),
      room: fc.constantFrom(...ROOMS),
      size: fc.integer({ min: 1, max: 20 }),
      client: fc.constantFrom(...CLIENTS),
    }),
  },
  { weight: 2, arbitrary: fc.record({ op: fc.constant("get" as const), room: fc.constantFrom(...ROOMS) }) },
);

interface Waiting {
  readonly message: Uint8Array;
  readonly client: string;
}

describe("the login relay under any run of asks and posts", () => {
  test("holds no more rooms or bytes than it may, lets no client have more unread messages waiting than it may, never loses a message nobody has read, and takes a new message whenever only empty or read rooms stand in its way (fix 1a7536248)", () => {
    fc.assert(
      fc.property(fc.array(stepArb, { minLength: 1, maxLength: 40 }), (steps) => {
        const relay = new Relay({ now: () => 1_000, ...LIMITS });
        const unread = new Map<string, Waiting>();
        const read = new Map<string, Uint8Array>();
        let stamp = 0;
        for (const step of steps) {
          const unreadBytes = [...unread.values()].reduce((sum, waiting) => sum + waiting.message.length, 0);
          if (step.op === "put") {
            stamp += 1;
            const message = new Uint8Array(step.size).fill(stamp);
            const result = relay.put(step.room, message, step.client);
            const waitingOfClient = [...unread.values()].filter((waiting) => waiting.client === step.client).length;
            const wanted = unread.has(step.room)
              ? "taken"
              : waitingOfClient >= LIMITS.perClient
                ? "yours"
                : unreadBytes + step.size > LIMITS.maxBytes || unread.size >= LIMITS.maxRooms
                  ? "full"
                  : "put";
            if (!(read.has(step.room) && result === "taken")) expect(result).toBe(wanted);
            if (result === "put") {
              read.delete(step.room);
              unread.set(step.room, { message, client: step.client });
            }
          } else {
            const got = relay.get(step.room);
            const waiting = unread.get(step.room);
            if (waiting) {
              expect(got).toEqual(waiting.message);
              unread.delete(step.room);
              read.set(step.room, waiting.message);
            } else if (got !== undefined) {
              expect(got).toEqual(read.get(step.room));
            }
          }
          const waitingBytes = [...unread.values()].reduce((sum, waiting) => sum + waiting.message.length, 0);
          expect(relay.size).toBeLessThanOrEqual(LIMITS.maxRooms);
          expect(relay.bytes).toBeLessThanOrEqual(LIMITS.maxBytes);
          expect(relay.bytes).toBeGreaterThanOrEqual(waitingBytes);
        }
      }),
      { numRuns: 200 },
    );
  });
});
