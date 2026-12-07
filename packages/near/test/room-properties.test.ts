import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { type NearCard, type NearLimits, NearRoom } from "../src/room.ts";

const LIMITS: NearLimits = {
  ttlMs: 30_000,
  waitMs: 50,
  maxEndpoints: 100,
  mailPerEndpoint: 3,
  maxMailTotalBytes: 1 << 20,
  maxPerNet: 3,
  pagePeers: 1,
};
const ENDPOINTS = Array.from({ length: 6 }, (_, i) => String(i).repeat(64));
const NETS = ["1111111111111111", "2222222222222222"] as const;

type Step =
  | {
      readonly op: "hold";
      readonly who: string;
      readonly net: string;
      readonly code: string;
      readonly topic: string;
      readonly cell: string;
    }
  | { readonly op: "bye"; readonly who: string }
  | { readonly op: "look"; readonly who: string };

const whoArb = fc.constantFrom(...ENDPOINTS);
const stepArb: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      op: fc.constant("hold" as const),
      who: whoArb,
      net: fc.constantFrom(NETS[0], NETS[0], NETS[1]),
      code: fc.constantFrom("", "", "", "1234"),
      topic: fc.constantFrom("", "", "", "talks"),
      cell: fc.constantFrom("", "w4rqqbt", "w4rqqbv", "9q8yyk8"),
    }),
  },
  { weight: 1, arbitrary: fc.record({ op: fc.constant("bye" as const), who: whoArb }) },
  { weight: 3, arbitrary: fc.record({ op: fc.constant("look" as const), who: whoArb }) },
);

interface Sight {
  v: string;
  readonly seen: Map<string, string>;
}

const said = (card: NearCard, how: string): string => `${how} ${card.header}`;

describe("the nearby room under any run of cards, moves and leavings", () => {
  test("a device that applies each page of changes sees exactly whom the whole list names, a page tells no more than it may, and a network with one topic and code takes only so many devices (fix 2eb077c0e)", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(stepArb, { minLength: 1, maxLength: 30 }), async (steps) => {
        const room = new NearRoom(LIMITS, () => 1_000);
        room.close();
        const placed = new Map<string, { readonly net: string; readonly group: string }>();
        const sights = new Map<string, Sight>();
        let renewal = 0;

        const look = async (who: string): Promise<void> => {
          const place = placed.get(who);
          if (!place) return;
          const sight = sights.get(who) ?? { v: "", seen: new Map<string, string>() };
          sights.set(who, sight);
          for (;;) {
            const page = await room.changes(who, sight.v, place.net);
            expect(page?.here).toBe(true);
            if (!page) return;
            expect(page.add.length + page.gone.length).toBeLessThanOrEqual(LIMITS.pagePeers as number);
            if (page.full) sight.seen.clear();
            for (const peer of page.add) sight.seen.set(peer.card.body.endpoint, said(peer.card, peer.how));
            for (const endpoint of page.gone) sight.seen.delete(endpoint);
            sight.v = page.v;
            if (!page.more) break;
          }
          const whole = await room.list(who, "", place.net);
          const named = new Map((whole?.peers ?? []).map((peer) => [peer.card.body.endpoint, said(peer.card, peer.how)]));
          expect(sight.seen).toEqual(named);
        };

        for (const step of steps) {
          if (step.op === "look") {
            await look(step.who);
            continue;
          }
          if (step.op === "bye") {
            room.bye(step.who);
            placed.delete(step.who);
            sights.delete(step.who);
            continue;
          }
          renewal += 1;
          const card: NearCard = { header: `header-${renewal}`, body: { endpoint: step.who, role: "take", topic: step.topic, name: "" } };
          const group = `${step.topic}\n${step.code}\n${step.net}`;
          const others = [...placed].filter(([who, place]) => who !== step.who && place.group === group).length;
          const held = room.hold(card, `cid-${renewal}`, step.net, step.code, step.cell);
          expect(held).toBe(others >= (LIMITS.maxPerNet as number) ? "crowded" : "ok");
          if (held === "ok") placed.set(step.who, { net: step.net, group });
        }
        for (const who of ENDPOINTS) await look(who);
      }),
      { numRuns: 150 },
    );
  });
});
