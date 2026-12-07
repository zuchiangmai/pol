import { type FakeService, failure, start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import fc from "fast-check";
import { expect, test } from "vitest";
import * as postApp from "../src/index.ts";
import type { PostDraft, PostModel } from "../src/model.ts";
import { withdrawStep } from "../src/studio.ts";

const NOW = Date.UTC(2026, 10, 27, 4, 0, 0);
const ADA = "did:zu:ada";
const SERVED = ["x", "bsky", "threads"] as const;

const idle: FakeService = async (call) => {
  if (call === "state") return { on: false, broken: false, authKind: "oauth", queued: 0, accounts: [] };
  if (call === "queue") return { jobs: [] };
  return {};
};
const ai: FakeService = async () => ({ text: "" });

test("after the city turns its services on and off in any order, settled or not in between, each platform and the AI are offered exactly when last left on (fix 2f505b175)", async () => {
  const stepArb = fc.record({ name: fc.constantFrom(...SERVED, "ai"), on: fc.boolean(), settle: fc.boolean() });
  await fc.assert(
    fc.asyncProperty(fc.array(stepArb, { minLength: 1, maxLength: 8 }), async (steps) => {
      const device = start(postApp, { me: ADA, now: NOW, services: {} });
      const model = device.model<PostModel>("post");
      await device.settle();
      const left = new Map<string, boolean>();
      for (const step of steps) {
        device.serve(step.name, step.on ? (step.name === "ai" ? ai : idle) : undefined);
        left.set(step.name, step.on);
        if (step.settle) await device.settle();
      }
      await device.settle();
      const snap = model.sources.studio.getSnapshot();
      for (const name of SERVED) {
        const on = left.get(name) === true;
        expect(snap.platforms.find((p) => p.platform === name)).toMatchObject({ available: on, known: on });
      }
      expect(snap.aiAvailable).toBe(left.get("ai") === true);
      device.dispose();
    }),
    { numRuns: 25 },
  );
});

test("a send lists every chosen account once, sends to the usable ones and keeps on the draft exactly those gone or broken, as not sent (fix 73d8da78e)", async () => {
  const stateArb = fc.constantFrom<"ok" | "broken" | "gone">("ok", "ok", "broken", "gone");
  await fc.assert(
    fc.asyncProperty(fc.array(stateArb, { minLength: 1, maxLength: 5 }), async (states) => {
      const ids = states.map((_, i) => `x-${i}`);
      const published: string[] = [];
      const x: FakeService = async (call, input) => {
        if (call === "state") {
          const there = ids.filter((_, i) => states[i] !== "gone");
          return {
            on: there.length > 0,
            broken: false,
            authKind: "oauth",
            queued: 0,
            accounts: there.map((id) => ({ id, handle: id, name: "Ada", owner: "me", broken: states[ids.indexOf(id)] === "broken" })),
          };
        }
        if (call === "queue") return { jobs: [] };
        if (call === "publish") {
          published.push(String(input.account));
          return { items: (input.posts as ValueMap[]).map((_, i) => ({ id: `${input.account}-${i}`, url: `https://x.example/${i}` })) };
        }
        return {};
      };
      const device = start(postApp, { me: ADA, now: NOW, services: { x } });
      const model = device.model<PostModel>("post");
      await device.settle();
      await model.refreshConnections();
      const targets: PostDraft["targets"] = ids.map((account) => ({ platform: "x", owner: "me", account }));
      const draft: PostDraft = {
        id: "many",
        segments: [{ id: "many-s0", text: "One post", media: [] }],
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
      };
      await model.saveDraft(draft);

      const res = await model.publishDraft({ draftId: "many" });
      await device.settle();
      const usable = ids.filter((_, i) => states[i] === "ok");
      const unusable = targets.filter((_, i) => states[i] !== "ok");
      expect(res.results.length).toBe(ids.length);
      expect(res.sentCount).toBe(usable.length);
      expect(res.results.filter((r) => r.ok).length).toBe(usable.length);
      expect(res.results.filter((r) => !r.ok && r.error === "account").length).toBe(unusable.length);
      expect(res.errors.length).toBe(unusable.length);
      expect([...published].sort()).toEqual(usable);
      expect(model.sources.studio.getSnapshot().drafts.find((d) => d.id === "many")?.targets).toEqual(
        unusable.length > 0 ? unusable : undefined,
      );
      device.dispose();
    }),
    { numRuns: 25 },
  );
});

test("a send the host answers late is asked for again under the very same id, at most 15 times: answered in time it is sent once, else its result is not known yet and the draft stays (fix f6d09e10e)", async () => {
  await fc.assert(
    fc.asyncProperty(fc.nat({ max: 18 }), fc.constantFrom("timeout", "offline"), async (late, word) => {
      const asked: string[] = [];
      const x: FakeService = async (call, input) => {
        if (call === "state") {
          return {
            on: true,
            broken: false,
            authKind: "oauth",
            queued: 0,
            account: { id: "x-1", handle: "ada_x", name: "Ada" },
            accounts: [{ id: "x-1", handle: "ada_x", name: "Ada", owner: "me", broken: false }],
          };
        }
        if (call === "queue") return { jobs: [] };
        if (call === "publish") {
          asked.push(String(input.id));
          if (asked.length <= late) throw failure(word, `x/publish: ${word}`, "x", "publish");
          return { items: [{ id: "tw-1", url: "https://x.com/ada_x/status/1" }] };
        }
        return {};
      };
      const device = start(postApp, { me: ADA, now: NOW, services: { x } });
      const model = device.model<PostModel>("post");
      await device.settle();
      await model.refreshConnections();
      const draftId = await model.createDraft("One slow post");
      device.tick(1_000);
      const res = await model.publishDraft({ draftId });
      await device.settle();
      const asks = word === "timeout" ? Math.min(late + 1, 15) : Math.min(late + 1, 1);
      const sent = asks > late;
      expect(asked.length).toBe(asks);
      expect(new Set(asked).size).toBe(1);
      expect(res.sentCount).toBe(sent ? 1 : 0);
      expect(res.results.map((r) => (r.ok ? "" : r.error))).toEqual([sent ? "" : word]);
      expect(model.sources.studio.getSnapshot().drafts.some((d) => d.id === draftId)).toBe(!sent);
      device.dispose();
    }),
    { numRuns: 25 },
  );
});

test("a withdrawn draft's jobs are taken off the host again unless every one is finished: any other state, one the host adds later too, still may go out (fix 8e2de786f)", () => {
  const finished = ["sent", "partial", "failed"];
  const statusArb = fc.oneof(fc.constantFrom(...finished, "queued", "running"), fc.string({ maxLength: 8 }));
  fc.assert(
    fc.property(fc.array(statusArb, { maxLength: 8 }), (statuses) => {
      const jobs = statuses.map((status) => ({ status }));
      const waits = statuses.some((status) => !finished.includes(status));
      expect(withdrawStep(jobs)).toBe(waits ? "again" : "done");
      expect(withdrawStep([...jobs].reverse())).toBe(withdrawStep(jobs));
      expect(withdrawStep([...jobs, { status: "sent" }])).toBe(withdrawStep(jobs));
    }),
    { numRuns: 200 },
  );
});
