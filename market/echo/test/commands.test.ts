import { start } from "@pol/app-kit/testing";
import { describe, expect, test } from "vitest";
import * as echo from "../src/index.ts";
import type { EchoModel } from "../src/model.ts";

const CITY = "did:zu:city";
const COORD = "did:zu:coord";
const HOST = "did:zu:host";
const RES = "did:zu:resident";
const START = Date.UTC(2026, 10, 17, 19, 0);
const NOW = START + 2 * 86_400_000;
const TALK = `${HOST}~talk`;

function seedTalk(device: ReturnType<typeof start>): void {
  device.seed(HOST, {
    type: "ev/event",
    key: "talk",
    to: CITY,
    body: {
      title: "Zu Protocol Night",
      start: START,
      end: START + 3_600_000,
      place: "Main Hall",
      about: "Local-first workshop",
    },
  });
  device.seed(COORD, { type: "ev/review", key: TALK, to: CITY, body: { ok: true } });
  device.seed(COORD, {
    type: "echo/mention",
    key: "x:1001",
    to: CITY,
    at: START + 3_600_000,
    body: {
      of: TALK,
      url: "https://x.com/ada/status/1001",
      pf: "x",
      author: "ada",
      title: "Night recap",
      quote: "Great local-first demo",
      via: "hand",
      snaps: [{ at: START + 3_600_000, n: [["like", 15]] }],
    },
  });
}

describe("echo headless commands", () => {
  test("cold-start offline reads (summary, ledger, quota) succeed immediately without UI subscription or host", async () => {
    const device = start(echo, {
      me: COORD,
      roles: ["coordinator"],
      residents: [COORD, HOST, RES],
      now: NOW,
      offline: true,
      hangHost: true,
    });
    device.office("coordinator", [COORD]);
    seedTalk(device);

    const model = device.model<EchoModel>("echo");
    const t0 = performance.now();
    const sum = await model.commands.summary.run({});
    const led = await model.commands.ledger.run({});
    const quo = await model.commands.quota.run({});
    const elapsed = performance.now() - t0;

    expect(sum.ok).toBe(true);
    if (sum.ok) {
      expect(sum.data.events).toHaveLength(1);
      expect(sum.data.events[0]?.title).toBe("Zu Protocol Night");
      expect(sum.data.watches[0]?.code).toBeTruthy();
    }
    expect(led.ok).toBe(true);
    if (led.ok) {
      expect(led.data.total).toBe(1);
      expect(led.data.items[0]?.key).toBe("x:1001");
    }
    expect(quo.ok).toBe(true);
    if (quo.ok) {
      expect(typeof quo.data.available).toBe("boolean");
      expect(quo.data.caps).toBeUndefined();
    }
    expect(elapsed).toBeLessThan(100);
    device.dispose();
  });

  test("resolves watch short codes for addLink, judge, ledger, and returns structured nextStep on error", async () => {
    const device = start(echo, {
      me: COORD,
      roles: ["coordinator"],
      residents: [COORD, HOST, RES],
      now: NOW,
      offline: true,
      hangHost: true,
    });
    device.office("coordinator", [COORD]);
    seedTalk(device);

    const model = device.model<EchoModel>("echo");
    const sum = await model.commands.summary.run({});
    expect(sum.ok).toBe(true);
    const code = sum.ok ? (sum.data.watches[0]?.code ?? "") : "";
    expect(code).not.toBe("");

    const added = await model.commands.addLink.run({
      target: code,
      url: "https://bsky.app/profile/bob.bsky.social/post/3ktest",
    });
    expect(added.ok).toBe(true);

    const led = await model.commands.ledger.run({ target: code, verdict: "all" });
    expect(led.ok).toBe(true);
    if (led.ok) {
      expect(led.data.targetId).toBe(TALK);
      expect(led.data.total).toBe(2);
    }

    const judged = await model.commands.judge.run({
      target: code,
      keys: ["bsky:bob.bsky.social_3ktest"],
      verdict: "n",
    });
    expect(judged.ok).toBe(true);

    const missing = await model.commands.ledger.run({ target: "nope-missing" });
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.error.code).toBe("not_found");
      expect(missing.error.nextStep).toContain("echo.summary");
    }

    const badQuota = await model.commands.setQuota.run({ run: 0, month: 100 });
    expect(badQuota.ok).toBe(false);
    if (!badQuota.ok) {
      expect(badQuota.error.code).toBe("invalid");
      expect(badQuota.error.field).toBe("run");
      expect(badQuota.error.nextStep).toContain("--run");
    }
    device.dispose();
  });

  test("setQuota updates caps via svc.echo and rejects non-coordinators with nextStep", async () => {
    let caps = { run: 30, month: 300 };
    const device = start(echo, {
      me: COORD,
      roles: ["coordinator"],
      residents: [COORD, HOST, RES],
      now: NOW,
      services: {
        echo: async (call, input) => {
          if (call === "caps") {
            caps = { run: Number(input.run), month: Number(input.month) };
            return { caps };
          }
          return { channels: [], providers: [], caps, usage: { month: "2026-11", calls: 2 } };
        },
      },
    });
    device.office("coordinator", [COORD]);
    const model = device.model<EchoModel>("echo");

    const updated = await model.commands.setQuota.run({ run: 25, month: 250 });
    expect(updated.ok).toBe(true);
    if (updated.ok) {
      expect(updated.data.caps).toEqual({ run: 25, month: 250 });
    }

    device.as(RES, [], true);
    const denied = await model.commands.setQuota.run({ run: 10, month: 100 });
    expect(denied.ok).toBe(false);
    if (!denied.ok) {
      expect(denied.error.code).toBe("forbidden");
      expect(denied.error.nextStep).toBeTruthy();
    }
    device.dispose();
  });

  test("echo.stop, listen, revisit, and keep reject missing targets with not_found and zero svc.echo calls under hangHost", async () => {
    const device = start(echo, {
      me: COORD,
      roles: ["coordinator"],
      residents: [COORD, HOST, RES],
      now: NOW,
      offline: true,
      hangHost: true,
    });
    device.office("coordinator", [COORD]);
    seedTalk(device);

    const model = device.model<EchoModel>("echo");
    const t0 = performance.now();
    const stopped = await model.commands.stop.run({ target: "missing-watch-id" });
    const listened = await model.commands.listen.run({ target: "missing-watch-id", maxCalls: 10 });
    const revisited = await model.commands.revisit.run({ target: "missing-watch-id" });
    const kept = await model.commands.keep.run({ target: "missing-watch-id", keys: ["x:1001"] });
    const elapsed = performance.now() - t0;

    for (const outcome of [stopped, listened, revisited, kept]) {
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) {
        expect(outcome.error.code).toBe("not_found");
        expect(outcome.error.field).toBe("target");
        expect(outcome.error.retryable).toBe(false);
        expect(outcome.error.nextStep).toContain("echo.summary");
      }
    }
    expect(device.calls).toHaveLength(0);
    expect(elapsed).toBeLessThan(200);
    device.dispose();
  });
});
