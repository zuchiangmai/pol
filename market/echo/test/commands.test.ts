import { start } from "@pol/app-kit/testing";
import { describe, expect, test } from "vitest";
import * as echo from "../src/index.ts";
import type { EchoModel } from "../src/model.ts";
import { startEchoHost } from "./host-harness.ts";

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
      expect(sum.data.events).toEqual([]);
      expect(sum.data.watches).toEqual([]);
    }
    expect(led.ok).toBe(true);
    if (led.ok) {
      expect(led.data.total).toBe(0);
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
    const device = startEchoHost({
      me: COORD,
      roles: ["coordinator"],
      residents: [COORD, HOST, RES],
      now: NOW,
    });
    device.office("coordinator", [COORD]);
    seedTalk(device);
    await device.syncHost();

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
    const callsBefore = device.calls.length;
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
    expect(device.calls).toHaveLength(callsBefore);
    expect(elapsed).toBeLessThan(200);
    device.dispose();
  });

  test("echo summary, ledger, and quota paginate deterministically via limit and cursor", async () => {
    const mockSvc = {
      channels: [
        { id: "x", group: "social", free: false, on: true, provider: "twitterapi" },
        { id: "gh", group: "code", free: true, on: true, provider: "github" },
        { id: "web", group: "web", free: false, on: true, provider: "brave" },
      ],
      providers: [
        { id: "twitterapi", status: "ready", from: "city" },
        { id: "github", status: "ready", from: "city" },
        { id: "brave", status: "ready", from: "city" },
      ],
      caps: { run: 30, month: 300 },
      usage: { month: "2026-11", calls: 1 },
    };
    const device = startEchoHost({
      me: COORD,
      roles: ["coordinator"],
      residents: [COORD, HOST, RES],
      now: NOW,
      onEchoCall: async (call, _input, next) => {
        if (call === "state") return mockSvc;
        if (call === "snapshot") {
          const res = await next();
          if (typeof res.snapshot === "string") {
            const parsed = JSON.parse(res.snapshot) as { echo: Record<string, unknown> };
            parsed.echo.service = mockSvc;
            return { snapshot: JSON.stringify(parsed) };
          }
          return res;
        }
        return undefined;
      },
    });
    device.office("coordinator", [COORD]);
    seedTalk(device);
    for (const k of ["1002", "1003"]) {
      device.seed(COORD, {
        type: "echo/mention",
        key: `x:${k}`,
        to: CITY,
        at: START + 3_600_000,
        body: {
          of: TALK,
          url: `https://x.com/ada/status/${k}`,
          pf: "x",
          author: "ada",
          title: `Recap ${k}`,
          quote: "Local-first",
          via: "hand",
          snaps: [{ at: START + 3_600_000, n: [["like", Number(k)]] }],
        },
      });
    }
    for (const n of [1, 2]) {
      const evKey = `talk-${n}`;
      const evRef = `${HOST}~${evKey}`;
      device.seed(HOST, {
        type: "ev/event",
        key: evKey,
        to: CITY,
        body: { title: `Event ${n}`, start: START + n * 3_600_000, end: START + (n + 1) * 3_600_000, place: "Hall", about: "" },
      });
      device.seed(COORD, { type: "ev/review", key: evRef, to: CITY, body: { ok: true } });
    }
    await device.syncHost();
    const model = device.model<EchoModel>("echo");

    for (const spec of Object.values(model.commands)) {
      expect(spec.ret).toBeDefined();
    }

    await model.commands.saveWatch.run({ kind: "creator", title: "Creator One" });
    await model.commands.saveWatch.run({ kind: "creator", title: "Creator Two" });

    const sum1 = await model.commands.summary.run({ limit: 2 });
    expect(sum1.ok).toBe(true);
    if (!sum1.ok) return;
    expect(sum1.data.watches).toHaveLength(2);
    expect(sum1.data.nextCursor).toBe("2");
    const sum2 = await model.commands.summary.run({ limit: 2, cursor: sum1.data.nextCursor ?? "" });
    expect(sum2.ok).toBe(true);
    if (!sum2.ok) return;
    expect(sum2.data.watches).toHaveLength(1);
    expect(sum2.data.nextCursor).toBeUndefined();

    const led1 = await model.commands.ledger.run({ verdict: "all", limit: 2 });
    expect(led1.ok).toBe(true);
    if (!led1.ok) return;
    expect(led1.data.items).toHaveLength(2);
    expect(led1.data.nextCursor).toBe("2");
    const led2 = await model.commands.ledger.run({ verdict: "all", limit: 2, cursor: led1.data.nextCursor ?? "" });
    expect(led2.ok).toBe(true);
    if (!led2.ok) return;
    expect(led2.data.items).toHaveLength(1);
    expect(led2.data.nextCursor).toBeUndefined();

    const q1 = await model.commands.quota.run({ refresh: true, limit: 2 });
    expect(q1.ok).toBe(true);
    if (!q1.ok) return;
    expect(q1.data.providers).toHaveLength(2);
    expect(q1.data.channels).toHaveLength(2);
    expect(q1.data.nextCursor).toBe("2");
    const q2 = await model.commands.quota.run({ limit: 2, cursor: q1.data.nextCursor ?? "" });
    expect(q2.ok).toBe(true);
    if (!q2.ok) return;
    expect(q2.data.providers).toHaveLength(1);
    expect(q2.data.channels).toHaveLength(1);
    expect(q2.data.nextCursor).toBeUndefined();

    device.seed(COORD, {
      type: "echo/mention",
      key: "x:own-1",
      to: CITY,
      at: START,
      body: {
        of: TALK,
        url: "https://x.com/zuchiangmai/status/2001",
        pf: "x",
        author: "zuchiangmai",
        role: "own",
        title: "Protocol Night Notes",
        quote: "Local-first protocol recap",
        via: "hand",
        snaps: [
          { at: START + 1_800_000, views: 500, n: [["like", 12]] },
          { at: START + 7_200_000, views: 1800, n: [["like", 46]] },
        ],
      },
    });
    await device.syncHost();

    const cf = await model.commands.content.run({ limit: 1 });
    expect(cf.ok).toBe(true);
    if (cf.ok) {
      expect(cf.data.totalContents).toBe(1);
      expect(cf.data.items[0]?.deltaEng).toBe(34);
      expect(cf.data.items[0]?.snaps).toHaveLength(2);
      expect(cf.data.sentiment.total).toBeGreaterThan(0);
    }

    const tp = await model.commands.topics.run({ limit: 5 });
    expect(tp.ok).toBe(true);
    if (tp.ok) {
      expect(tp.data.total).toBeGreaterThan(0);
      expect(tp.data.items[0]?.liveSummary.viewpoints.length).toBeGreaterThan(0);
    }

    device.dispose();
  });

  test("saveAccount, setAccountEntities, and removeAccount enforce coordinator auth and structured errors", async () => {
    const device = startEchoHost({
      me: COORD,
      roles: ["coordinator"],
      residents: [COORD, HOST, RES],
      now: NOW,
    });
    device.office("coordinator", [COORD]);
    await device.syncHost();
    const model = device.model<EchoModel>("echo");

    const bad = await model.commands.saveAccount.run({ handles: [{ pf: "", handle: "" }] });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.error.code).toBe("invalid");
      expect(bad.error.nextStep).toBeTruthy();
    }

    const ok = await model.commands.saveAccount.run({ handles: [{ pf: "x", handle: "zcm_cmd" }] });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.data.keys).toEqual(["x:zcm_cmd"]);

    device.as(RES, [], true);
    const denied = await model.commands.saveAccount.run({ handles: [{ pf: "x", handle: "other_cmd" }] });
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.error.code).toBe("forbidden");

    const deniedRemove = await model.commands.removeAccount.run({ accountKey: "x:zcm_cmd" });
    expect(deniedRemove.ok).toBe(false);
    if (!deniedRemove.ok) expect(deniedRemove.error.code).toBe("forbidden");
    device.dispose();
  });
});
