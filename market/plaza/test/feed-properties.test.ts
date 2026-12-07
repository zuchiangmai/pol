import { start } from "@pol/app-kit/testing";
import fc from "fast-check";
import { expect, test } from "vitest";
import * as plaza from "../src/index.ts";
import type { PlazaModel } from "../src/model.ts";
import { CITY_CARD_KEY, CITY_CARD_TYPE } from "../src/units.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const wordArb = fc.string({ unit: fc.constantFrom("a", "e", "k", "m", "t", "z"), minLength: 2, maxLength: 6 });
const variantArb = fc.record({
  venue: fc.option(fc.array(wordArb, { minLength: 1, maxLength: 2 }), { nil: undefined }),
  upper: fc.boolean(),
  wide: fc.boolean(),
});

test("meetings whose titles differ only by an @ venue ending, letter case or spacing are one series: the showcase shows one of them (fix ebb5fa6bb)", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(wordArb, { minLength: 1, maxLength: 3 }),
      fc.array(variantArb, { minLength: 2, maxLength: 4 }),
      async (words, variants) => {
        const device = start(plaza, { me: HOST, roles: ["curator"], residents: [HOST, "did:zu:res"], now: NOW });
        device.seed(CITY, { type: CITY_CARD_TYPE, key: CITY_CARD_KEY, to: CITY, body: { name: "Zuzalu ChiangMai" } });
        const titles = variants.map((v) => {
          const base = words.join(v.wide ? "   " : " ");
          const said = v.venue === undefined ? base : `${base} @ ${v.venue.join(" ")}`;
          return v.upper ? said.toUpperCase() : said;
        });
        titles.forEach((title, i) => {
          const start = NOW - (i + 2) * DAY;
          device.seed(HOST, {
            type: "ev/event",
            key: `e${i}`,
            to: CITY,
            body: { title, start, end: start + 2 * HOUR, place: "Hall", about: "" },
          });
          device.seed("did:zu:res", {
            type: "arc/file",
            key: `p${i}`,
            to: CITY,
            at: NOW - HOUR,
            body: {
              kind: "image",
              title: `p${i}`,
              event: `${HOST}~e${i}`,
              file: { cid: `bafkreiseries${i}`, type: "image/webp", size: 1024 },
              w: 1200,
              h: 800,
            },
          });
        });
        await device.settle();
        const events = device.model<PlazaModel>("plaza").sources.plaza.getSnapshot().events;
        expect(events.map((e) => e.title).sort()).toEqual([...titles].sort());
        expect(events.filter((e) => e.shown).length).toBe(1);
        device.dispose();
      },
    ),
    { numRuns: 25 },
  );
});

test("a recording with a curated note is listed once among an event's materials, under the note's title with any Recording lead taken off, else under its own (fix ea6085177)", async () => {
  const leadArb = fc.constantFrom("", "Recording · ", "recording: ", "RECORDING - ", "录音 • ", "  Recording ·");
  await fc.assert(
    fc.asyncProperty(wordArb, fc.option(fc.tuple(leadArb, wordArb), { nil: undefined }), async (own, note) => {
      const device = start(plaza, { me: HOST, roles: ["curator"], residents: [HOST, "did:zu:res"], now: NOW });
      device.seed(CITY, { type: CITY_CARD_TYPE, key: CITY_CARD_KEY, to: CITY, body: { name: "Zuzalu ChiangMai" } });
      const start0 = NOW - 4 * DAY;
      device.seed(HOST, {
        type: "ev/event",
        key: "talk",
        to: CITY,
        body: { title: "Opening", start: start0, end: start0 + 2 * HOUR, place: "Hall", about: "" },
      });
      device.seed("did:zu:res", {
        type: "tape/take",
        key: "take-1",
        to: CITY,
        at: start0 + HOUR,
        body: {
          event: `${HOST}~talk`,
          title: `take ${own}`,
          start: start0,
          parts: [{ n: 0, file: "bafkreitalk", size: 2048, t0: 0, dur: 920_000, mime: "audio/webm", lv: "4488" }],
        },
      });
      if (note !== undefined) {
        device.seed("did:zu:res", {
          type: "arc/item",
          key: "tape-take-1",
          to: CITY,
          at: start0 + HOUR,
          body: { kind: "note", title: `${note[0]}${note[1]} `, event: `${HOST}~talk` },
        });
      }
      await device.settle();
      const materials =
        device
          .model<PlazaModel>("plaza")
          .sources.plaza.getSnapshot()
          .events.find((e) => e.title === "Opening")?.materials ?? [];
      expect(materials.map((m) => [m.kind, m.title])).toEqual([["audio", note === undefined ? `take ${own}` : note[1]]]);
      device.dispose();
    }),
    { numRuns: 25 },
  );
});
