import { ref, unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import fc from "fast-check";
import { expect, test } from "vitest";
import * as live from "../src/index.ts";
import { REFUSED } from "../src/live.ts";
import type { LiveModel } from "../src/model.ts";

const NOW = Date.UTC(2026, 11, 8, 12, 0);
const HOUR = 3_600_000;
const CITY = "did:zu:city";
const HOST = "did:zu:host";
const VOICES = ["did:zu:g1", "did:zu:g2", "did:zu:g3", "did:zu:g4", "did:zu:g5"] as const;
const EVENT = ref(HOST, "talk");
const ANSWER = { views: [{ name: "先问题", say: "先把问题讲清楚", of: [1, 2] }], skip: [], agree: 2 };

type Step = "poll" | "poke" | "ask" | "seal" | "draft" | "offline" | "online" | "tick";
const stepArb: fc.Arbitrary<Step> = fc.constantFrom("poll", "poke", "ask", "seal", "draft", "offline", "online", "tick");

test("once Live is switched off for an event, nothing the host's device is asked to do, on line or off and however much time passes, seals a report, writes a summary or asks the city's AI (fix 895567bff)", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 4, max: VOICES.length }),
      fc.array(stepArb, { minLength: 1, maxLength: 8 }),
      async (spoke, steps) => {
        const asked: unknown[] = [];
        const device = start(live, {
          me: HOST,
          roles: ["coordinator"],
          residents: [HOST, ...VOICES],
          now: NOW,
          services: {
            ai: async (_call, input) => {
              asked.push(input);
              return { text: JSON.stringify(ANSWER), model: "m", tokens: 10, cut: false };
            },
          },
        });
        const model = device.model<LiveModel>("live");
        device.seed(HOST, {
          type: "ev/event",
          key: "talk",
          to: CITY,
          body: { title: "圆桌", start: NOW - HOUR, end: NOW + HOUR, place: "大厅", about: "", live: true, checkin: "host" },
        });
        VOICES.slice(0, spoke).forEach((who, at) => {
          device.seed(who, { type: "ev/join", key: EVENT, to: CITY, body: {} });
          device.seed(HOST, { type: "ev/seen", key: `talk~${who}`, to: CITY, at: NOW - HOUR, body: { who, event: EVENT, how: "manual" } });
          device.seed(who, { type: "live/say", key: `s${at}`, to: CITY, at: NOW - 5000 + at, body: { event: EVENT, text: `想法${at}` } });
        });
        device.seed(HOST, {
          type: "ev/capability",
          key: `${EVENT}~live`,
          to: CITY,
          at: NOW - 1000,
          body: { event: EVENT, capability: "live", enabled: false },
        });
        device.online(true);
        await device.settle();
        for (const step of steps) {
          const refused = async (done: Promise<unknown>): Promise<void> => {
            await expect(done).rejects.toThrow(REFUSED.off);
          };
          if (step === "poll") await model.poll(EVENT);
          else if (step === "poke") await unwrapOutcome(model.commands.summarize.run({ event: EVENT, poke: true }));
          else if (step === "ask") await unwrapOutcome(model.commands.summarize.run({ event: EVENT, poke: false }));
          else if (step === "seal") await refused(unwrapOutcome(model.commands.seal.run({ event: EVENT, title: "关了以后", about: "" })));
          else if (step === "draft") await refused(unwrapOutcome(model.commands.draftAbout.run({ event: EVENT })));
          else if (step === "offline") device.online(false);
          else if (step === "online") device.online(true);
          else device.tick(10 * 60_000);
          await device.settle();
        }
        device.online(true);
        await device.settle();
        expect(asked).toEqual([]);
        expect(device.records("live/view")).toEqual([]);
        expect(device.records("live/report")).toEqual([]);
      },
    ),
    { numRuns: 40 },
  );
});
