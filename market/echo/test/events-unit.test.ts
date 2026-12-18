import { expect, test } from "vitest";
import type { EchoModel } from "../src/model.ts";
import { startEchoHost } from "./host-harness.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const GUEST = "did:zu:guest";
const EVENT = `${HOST}~k1`;
const NOW = 30_000;

test("host snapshot folds the city's event records in any order, and lists the event whatever a switch record says", async () => {
  const run = async (reverse: boolean) => {
    const dev = startEchoHost({
      me: HOST,
      city: CITY,
      residents: [HOST, GUEST],
      now: NOW,
    });
    try {
      const seeds = [
        {
          by: HOST,
          type: "ev/event",
          key: "k1",
          to: CITY,
          at: 100,
          body: { title: "读书会", start: 10_000, end: 20_000, place: "天台", about: "" },
        },
        {
          by: HOST,
          type: "ev/capability",
          key: `${EVENT}~echo`,
          to: CITY,
          at: 200,
          body: { event: EVENT, capability: "echo", enabled: false },
        },
        { by: GUEST, type: "pod/show", key: "podcast", to: CITY, at: 50, body: { title: "x", about: "" } },
        {
          by: HOST,
          type: "ev/event",
          key: "k9",
          to: "did:zu:other",
          at: 1,
          body: { title: "x", start: 10_000, end: 20_000, place: "x", about: "" },
        },
      ];
      for (const s of reverse ? [...seeds].reverse() : seeds) {
        dev.seed(s.by, { type: s.type, key: s.key, to: s.to, at: s.at, body: s.body });
      }
      await dev.syncHost();
      const model = dev.model<EchoModel>("echo");
      return {
        untracked: model.sources.echo.getSnapshot().untrackedEvents.map((e) => e.id),
        recap: [...model.sources.recap.getSnapshot().rows.keys()],
      };
    } finally {
      dev.dispose();
    }
  };

  expect(await run(false)).toEqual({ untracked: [EVENT], recap: [EVENT] });
  expect(await run(true)).toEqual({ untracked: [EVENT], recap: [EVENT] });
});
