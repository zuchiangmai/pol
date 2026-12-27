import { start } from "@pol/app-kit/testing";
import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { idOf } from "../src/fold.ts";
import * as archive from "../src/index.ts";
import type { Archive, ArchiveModel } from "../src/model.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const ADA = "did:zu:ada";
const COORD = "did:zu:coord";
const VISITOR = "did:zu:visitor";
const GUEST = "did:zu:guest";
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const BODY = { title: "Opening night", start: NOW - 86_400_000, end: NOW - 80_000_000, place: "Square", about: "" };

const eventArb = fc.record({
  host: fc.constantFrom("resident", "visitor", "city"),
  review: fc.constantFrom("none", "ok", "no"),
  cancelled: fc.boolean(),
  scope: fc.constantFrom(undefined, "public", "polis", "link"),
});
type Spec = typeof eventArb extends fc.Arbitrary<infer S> ? S : never;

const signerOf = (spec: Spec): string => (spec.host === "resident" ? HOST : spec.host === "visitor" ? VISITOR : CITY);

async function open(specs: readonly Spec[], me: string) {
  const device = start(archive, { me, residents: [HOST, ADA, COORD], now: NOW });
  device.office("coordinator", [COORD]);
  device.seed(COORD, { type: "sola/auto", key: "4seas", to: CITY, at: NOW - 120_000_000, body: { on: true, key: CITY } });
  specs.forEach((spec, i) => {
    const by = signerOf(spec);
    device.seed(by, {
      type: "ev/event",
      key: `e${i}`,
      to: CITY,
      at: NOW - 100_000_000,
      body: {
        ...BODY,
        ...(spec.scope ? { scope: spec.scope } : {}),
        ...(spec.host === "city" ? { src: { from: "sola", id: String(i), gid: "4seas" } } : {}),
        ...(spec.cancelled ? { state: "cancelled", cancelled: true } : {}),
      },
    });
    if (spec.review !== "none")
      device.seed(COORD, { type: "ev/review", key: `${by}~e${i}`, to: CITY, at: NOW - 99_000_000, body: { ok: spec.review === "ok" } });
  });
  const model = device.model<ArchiveModel>("archive");
  await device.settle();
  const world = (): Archive => model.sources.archive.getSnapshot();
  return { device, world };
}

const chanOf = (w: Archive, spec: Spec, i: number) => w.chans.get(idOf(`${signerOf(spec)}~e${i}`));

describe("an event's channel in the archive", () => {
  test("it is the city's exactly when a resident hosts it, the city itself signed it, or the city's calendar lists it, cancelled or not (fix 0d290ab86, fix a4c6a8b64, fix f9eee94e3, fix f3747485e)", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(eventArb, { minLength: 1, maxLength: 4 }), async (specs) => {
        const { world } = await open(specs, ADA);
        const w = world();
        specs.forEach((spec, i) => {
          const chan = chanOf(w, spec, i);
          expect(chan?.kind).toBe("event");
          const listed = spec.review === "ok" || (spec.review === "none" && spec.host !== "visitor");
          expect([i, chan?.city]).toEqual([i, spec.host !== "visitor" || listed ? CITY : ""]);
          expect(chan?.ev?.guestUpload === true).toBe(listed && !spec.cancelled && (!spec.scope || spec.scope === "public"));
        });
      }),
      { numRuns: 40 },
    );
  });

  test("any resident may add to it and keep files there, whoever hosts it and whatever its review; someone who takes no part in it may not (fix 1e1e14032)", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(eventArb, { minLength: 1, maxLength: 4 }), async (specs) => {
        const { device, world } = await open(specs, ADA);
        expect(specs.map((spec, i) => chanOf(world(), spec, i)?.may)).toEqual(specs.map(() => ({ add: true, file: true })));
        device.as(GUEST);
        await device.settle();
        expect(specs.map((spec, i) => chanOf(world(), spec, i)?.may.add)).toEqual(specs.map(() => false));
      }),
      { numRuns: 40 },
    );
  });
});
