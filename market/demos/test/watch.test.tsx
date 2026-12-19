// @vitest-environment happy-dom

import { failure, start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import type { ValueMap } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import * as demosApp from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";
import type { DemosCtx } from "../src/studio.ts";
import { backoffBaseMs, isRetryableError, jitterMs, openTaskWatch, type TaskWatchEnd } from "../src/watch.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

const NOW = Date.UTC(2026, 11, 18, 10, 0);
const CITY = "did:zu:city";
const ADA = "did:zu:ada";

let root: Context | undefined;

afterEach(async () => {
  if (root) {
    await root.fiber.dispose();
    root = undefined;
  }
  document.body.replaceChildren();
});

function seedCoordinator(device: ReturnType<typeof start>): void {
  device.seed(CITY, {
    type: "city/role",
    key: `coord-${ADA}`,
    to: CITY,
    at: NOW - 10_000,
    body: { who: ADA, kind: "coordinator", ok: true },
  });
}

test("openTaskWatch survives >= 12 consecutive transient errors with jittered exponential backoff, preserves incremental cursor on wake, and terminates on permanent 4xx refusals", async () => {
  expect([1, 2, 3, 4, 5, 6, 12].map(backoffBaseMs)).toEqual([400, 800, 1600, 3200, 6400, 10_000, 10_000]);
  expect(jitterMs(10_000, () => 0)).toBe(10_000);
  expect(jitterMs(10_000, () => 1)).toBe(5_000);
  expect(jitterMs(800, () => 0.5)).toBe(600);

  for (const transient of [
    failure("busy"),
    failure("offline"),
    failure("timeout"),
    { status: 0 },
    { status: 408 },
    { status: 425 },
    { status: 429 },
    { status: 502 },
    { status: 503 },
    new TypeError("Failed to fetch"),
  ]) {
    expect(isRetryableError(transient)).toBe(true);
  }
  for (const permanent of [
    failure("auth"),
    failure("deny"),
    failure("none"),
    failure("bad"),
    failure("closed"),
    failure("unregistered"),
    { status: 401 },
    { status: 403 },
    { status: 404 },
  ]) {
    expect(isRetryableError(permanent)).toBe(false);
  }

  const sleepDurations: number[] = [];
  const cursors: number[] = [];
  let detached = 0;
  let attempt = 0;

  const handle = openTaskWatch({
    startCursor: 1,
    pause: async (ms = 0) => {
      sleepDurations.push(ms);
    },
    random: () => 0.5,
    onDetach: () => {
      detached += 1;
    },
    fetchSnapshot: async (cursor) => {
      cursors.push(cursor);
      attempt += 1;
      if (attempt <= 14) {
        throw attempt % 2 === 1 ? failure("busy", "agent/get: 503", "agent", "get") : failure("offline", "agent/get: 0", "agent", "get");
      }
      return { kind: "done" };
    },
  });
  handle.start();
  const end: TaskWatchEnd = await handle.closed;
  expect(end).toEqual({ kind: "ended" });
  expect(detached).toBe(1);
  expect(attempt).toBe(15);
  expect(cursors[0]).toBe(1);
  expect(cursors.at(-1)).toBe(0);
  expect(sleepDurations.slice(0, 7)).toEqual([300, 600, 1200, 2400, 4800, 7500, 7500]);
  expect(sleepDurations).toHaveLength(14);

  let permanentAttempts = 0;
  const refusedWatch = openTaskWatch({
    startCursor: 1,
    pause: async () => {},
    random: () => 0,
    fetchSnapshot: async () => {
      permanentAttempts += 1;
      throw failure("auth", "agent/get: 401", "agent", "get");
    },
  });
  refusedWatch.start();
  const refusedEnd = await refusedWatch.closed;
  expect(permanentAttempts).toBe(1);
  expect(refusedEnd.kind).toBe("failed");

  const wakeCursors: number[] = [];
  let wakeFetches = 0;
  const incrementalWatch = openTaskWatch({
    startCursor: 3,
    pause: async () => {
      if (wakeFetches === 1) incrementalWatch.wake();
    },
    random: () => 0,
    fetchSnapshot: async (cursor) => {
      wakeCursors.push(cursor);
      wakeFetches += 1;
      if (wakeFetches === 1) {
        return { kind: "continue", nextCursor: 5, delayMs: 400 };
      }
      if (wakeFetches === 2) {
        return { kind: "continue", nextCursor: 7, delayMs: 150 };
      }
      return { kind: "done" };
    },
  });
  incrementalWatch.start();
  expect(await incrementalWatch.closed).toEqual({ kind: "ended" });
  expect(wakeCursors).toEqual([3, 5, 7]);
});

test("survives 14 consecutive transient busy/offline errors on agent.get and transitions UI out of running on recovery", async () => {
  await applyLanguages(["en"]);
  let getAttempts = 0;
  const job = "dm_reconnect_14";
  const device = start(demosApp, {
    me: ADA,
    city: CITY,
    roles: ["coordinator"],
    now: NOW,
    services: {
      agent: async (call, input) => {
        if (call === "state") return { key: "ok" };
        if (call === "list") return { jobs: [] };
        if (call === "bots-status") return { bots: [] };
        if (call === "bot-home")
          return { bot: String(input.bot ?? "pol"), owner: ADA, unread: 0, memoryCount: 0, routineCount: 0, updatedAt: NOW };
        if (call === "routine-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "start") return { job, bot: "pol", owner: ADA, role: "general", state: "running" };
        if (call === "get") {
          getAttempts += 1;
          if (getAttempts <= 14) {
            throw getAttempts % 2 === 0
              ? failure("offline", "agent/get: offline", "agent", "get")
              : failure("busy", "agent/get: busy", "agent", "get");
          }
          return {
            job,
            bot: "pol",
            owner: ADA,
            role: "general",
            state: "done",
            steps: 2,
            tokens: 80,
            text: "Completed after fourteen transient failures.",
            events: [
              { seq: 1, kind: "user", at: NOW, data: JSON.stringify({ text: "Audit venue power", inChat: true }) },
              {
                seq: 2,
                kind: "done",
                at: NOW + 2_000,
                data: JSON.stringify({ text: "Completed after fourteen transient failures.", verified: true }),
              },
            ],
          };
        }
        return {};
      },
    },
  });
  seedCoordinator(device);
  try {
    await device.settle();
    const model = device.model<DemosModel>("demos");
    const activeRoot = new Context();
    root = activeRoot;
    await activeRoot.use(ViewService);
    await activeRoot.use(renderer);
    await activeRoot.use(locale);
    const frame = await framed(activeRoot);
    await activeRoot.use(client);
    await activeRoot.use(guarded({ apply: (c: Context) => void c.provide("model.demos", model) }, "demos"));
    await vi.waitFor(() => expect(hasMainEntry(activeRoot, "demos")).toBe(true));
    frame.open("demos");
    const { box } = frame;

    const dispatched = await model.commands.dispatch.run({ ask: "Audit venue power", bot: "pol" });
    expect(dispatched.ok).toBe(true);

    await vi.waitFor(() => expect(getAttempts).toBeGreaterThanOrEqual(15));
    await vi.waitFor(() => expect(model.sources.state.getSnapshot().active?.state).toBe("done"));
    await vi.waitFor(() => expect(box.textContent).toContain("Completed after fourteen transient failures."));
    expect(box.querySelector(".dm-thinking-row")).toBeNull();
    expect(device.calls.findLast((c) => c.call === "get" && c.input.job === job)?.input.after).toBe(0);
  } finally {
    device.dispose();
  }
});

test("link/state up and browser wake events interrupt parked sleeps without duplicate listeners or after:0 focus refetch storms, and clean up on dispose", async () => {
  await applyLanguages(["en"]);
  let phase: "outage" | "recovered" | "streaming" = "outage";
  let parkedBackoffs = 0;
  let parkedPolls = 0;
  const releaseParked: (() => void)[] = [];
  const watchedJob = "dm_wake_active";
  const backgroundJob = "dm_wake_bg";
  const incrementalJob = "dm_wake_incremental";
  let incrementalGets = 0;

  const customApp = {
    ...demosApp,
    apply(ctx: DemosCtx) {
      const wrappedCtx: DemosCtx = {
        ...ctx,
        clock: {
          ...ctx.clock,
          pause: (ms = 0) => {
            if (ms >= 200 && phase === "outage") {
              parkedBackoffs += 1;
              return new Promise<void>((resolve) => {
                releaseParked.push(resolve);
              });
            }
            if (ms >= 150 && phase === "streaming" && incrementalGets === 1) {
              parkedPolls += 1;
              return new Promise<void>((resolve) => {
                releaseParked.push(resolve);
              });
            }
            return new Promise<void>((resolve) => setTimeout(resolve, 0));
          },
        },
      };
      demosApp.apply(wrappedCtx);
    },
  };

  const device = start(customApp, {
    me: ADA,
    city: CITY,
    roles: ["coordinator"],
    now: NOW,
    services: {
      agent: async (call, input) => {
        if (call === "state") return { key: "ok" };
        if (call === "bots-status") return { bots: [] };
        if (call === "bot-home")
          return { bot: String(input.bot ?? "pol"), owner: ADA, unread: 0, memoryCount: 0, routineCount: 0, updatedAt: NOW };
        if (call === "routine-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "list") {
          if (phase === "outage") {
            return {
              jobs: [
                {
                  job: backgroundJob,
                  bot: "pol",
                  owner: ADA,
                  role: "general",
                  state: "running",
                  ask: "Background sync",
                  steps: 1,
                  tokens: 10,
                  createdAt: NOW - 1_000,
                  updatedAt: NOW - 500,
                },
              ],
            };
          }
          return {
            jobs: [
              {
                job: watchedJob,
                bot: "pol",
                owner: ADA,
                role: "general",
                state: "done",
                ask: "Wake check",
                steps: 2,
                tokens: 40,
                deliverableCount: 0,
                checkpointCount: 0,
                createdAt: NOW,
                updatedAt: NOW + 1_000,
              },
              {
                job: backgroundJob,
                bot: "pol",
                owner: ADA,
                role: "general",
                state: "done",
                ask: "Background sync",
                steps: 2,
                tokens: 35,
                deliverableCount: 0,
                checkpointCount: 0,
                createdAt: NOW - 1_000,
                updatedAt: NOW + 900,
              },
            ],
          };
        }
        if (call === "start") {
          const id = phase === "streaming" ? incrementalJob : watchedJob;
          return { job: id, bot: "pol", owner: ADA, role: "general", state: "running" };
        }
        if (call === "get") {
          const id = String(input.job);
          if (phase === "outage") {
            throw failure("offline", "agent/get: offline", "agent", "get");
          }
          if (id === incrementalJob) {
            incrementalGets += 1;
            if (incrementalGets === 1) {
              return {
                job: id,
                bot: "pol",
                owner: ADA,
                role: "general",
                state: "running",
                steps: 1,
                tokens: 15,
                events: [
                  { seq: 1, kind: "user", at: NOW, data: JSON.stringify({ text: "Incremental wake", inChat: true }) },
                  { seq: 2, kind: "plan", at: NOW + 100, data: JSON.stringify({ steps: [{ title: "Step 1", status: "in_progress" }] }) },
                ],
              };
            }
            return {
              job: id,
              bot: "pol",
              owner: ADA,
              role: "general",
              state: "done",
              steps: 2,
              tokens: 30,
              text: "Incremental wake finished.",
              events: [
                {
                  seq: 3,
                  kind: "done",
                  at: NOW + 500,
                  data: JSON.stringify({ text: "Incremental wake finished.", verified: true }),
                },
              ],
            };
          }
          return {
            job: id,
            bot: "pol",
            owner: ADA,
            role: "general",
            state: "done",
            steps: 2,
            tokens: 40,
            text: id === watchedJob ? "Woke from link/state up." : "Background job reconciled.",
            events: [
              { seq: 1, kind: "user", at: NOW, data: JSON.stringify({ text: id, inChat: true }) },
              {
                seq: 2,
                kind: "done",
                at: NOW + 1_000,
                data: JSON.stringify({
                  text: id === watchedJob ? "Woke from link/state up." : "Background job reconciled.",
                  verified: true,
                }),
              },
            ],
          };
        }
        return {};
      },
    },
  });
  seedCoordinator(device);
  try {
    await device.settle();
    const model = device.model<DemosModel>("demos");
    const activeRoot = new Context();
    root = activeRoot;
    await activeRoot.use(ViewService);
    await activeRoot.use(renderer);
    await activeRoot.use(locale);
    const frame = await framed(activeRoot);
    await activeRoot.use(client);
    await activeRoot.use(guarded({ apply: (c: Context) => void c.provide("model.demos", model) }, "demos"));
    await vi.waitFor(() => expect(hasMainEntry(activeRoot, "demos")).toBe(true));
    frame.open("demos");
    const { box } = frame;

    const started = await model.commands.dispatch.run({ ask: "Wake check", bot: "pol" });
    expect(started.ok).toBe(true);
    await vi.waitFor(() => expect(parkedBackoffs).toBeGreaterThanOrEqual(1));
    expect(model.sources.state.getSnapshot().active?.state).toBe("running");

    phase = "recovered";
    (activeRoot as Context & { emit(name: string, ...args: unknown[]): void }).emit("link/state", "up", "down", "https://zuchiangmai.com");

    await vi.waitFor(() => expect(model.sources.state.getSnapshot().active?.state).toBe("done"));
    await vi.waitFor(() => expect(box.textContent).toContain("Woke from link/state up."));
    await vi.waitFor(() => expect(model.sources.state.getSnapshot().tasks.find((t) => t.job === backgroundJob)?.state).toBe("done"));
    expect(box.querySelector(".dm-thinking-row")).toBeNull();

    const callsBeforeVisibility = device.calls.filter((c) => c.call === "list").length;
    const getsBeforeVisibility = device.calls.filter((c) => c.call === "get" && c.input.job === watchedJob).length;
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(device.calls.filter((c) => c.call === "list").length).toBe(callsBeforeVisibility + 1));
    await new Promise<void>((r) => setTimeout(r, 15));
    expect(device.calls.filter((c) => c.call === "get" && c.input.job === watchedJob).length).toBe(getsBeforeVisibility);

    const listsBeforeFocus = device.calls.filter((c) => c.call === "list").length;
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(device.calls.filter((c) => c.call === "list").length).toBe(listsBeforeFocus + 1));
    await new Promise<void>((r) => setTimeout(r, 15));
    expect(device.calls.filter((c) => c.call === "list").length).toBe(listsBeforeFocus + 1);

    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(device.calls.filter((c) => c.call === "list").length).toBe(listsBeforeFocus + 2));
    await new Promise<void>((r) => setTimeout(r, 15));
    expect(device.calls.filter((c) => c.call === "list").length).toBe(listsBeforeFocus + 2);

    phase = "streaming";
    const startedIncremental = await model.commands.dispatch.run({ ask: "Incremental wake", bot: "pol" });
    expect(startedIncremental.ok).toBe(true);
    await vi.waitFor(() => expect(parkedPolls).toBe(1));
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(model.sources.state.getSnapshot().active?.state).toBe("done"));
    const incrementalCalls = device.calls.filter((c) => c.call === "get" && c.input.job === incrementalJob);
    expect(incrementalCalls.map((c) => c.input.after)).toEqual([0, 2]);

    await activeRoot.fiber.dispose();
    root = undefined;
    device.dispose();
    const callsAfterDispose = device.calls.length;
    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
    await new Promise<void>((r) => setTimeout(r, 10));
    expect(device.calls.length).toBe(callsAfterDispose);
  } finally {
    for (const release of releaseParked) release();
    device.dispose();
  }
});

test("live activity row never fabricates client-side elapsed minutes and taint never locks web search", async () => {
  await applyLanguages(["en"]);
  const startCalls: ValueMap[] = [];
  let mode: "thinking" | "tool" | "plan" = "thinking";
  const sixteenMinutesAgo = Date.now() - 16 * 60_000;
  const job = "dm_no_fake_clock";

  const device = start(demosApp, {
    me: ADA,
    city: CITY,
    roles: ["coordinator"],
    now: sixteenMinutesAgo,
    services: {
      agent: async (call, input) => {
        if (call === "state") return { key: "ok" };
        if (call === "list") return { jobs: [] };
        if (call === "bots-status") {
          return {
            bots: [
              {
                bot: "pol",
                owner: ADA,
                job,
                state: "running",
                tainted: true,
                unread: 0,
                memoryCount: 1,
                routineCount: 0,
                updatedAt: sixteenMinutesAgo,
              },
            ],
          };
        }
        if (call === "bot-home") {
          return {
            bot: "pol",
            owner: ADA,
            job,
            state: "running",
            tainted: true,
            unread: 0,
            memoryCount: 1,
            routineCount: 0,
            updatedAt: sixteenMinutesAgo,
          };
        }
        if (call === "routine-list") return { routines: [] };
        if (call === "memory-list") {
          return {
            memories: [{ id: "m1", bot: "pol", topic: "Notes", text: "Private note", tainted: true, updatedAt: sixteenMinutesAgo }],
          };
        }
        if (call === "start") {
          startCalls.push(input);
          return { job, bot: "pol", owner: ADA, role: "general", state: "running" };
        }
        if (call === "get") {
          const baseEvents = [
            { seq: 1, kind: "user", at: sixteenMinutesAgo, data: JSON.stringify({ text: "Research solar roofs", inChat: true }) },
          ];
          const extra =
            mode === "tool"
              ? [{ seq: 2, kind: "tool_call", at: sixteenMinutesAgo + 100, data: JSON.stringify({ callId: "c1", tool: "web_search" }) }]
              : mode === "plan"
                ? [
                    {
                      seq: 2,
                      kind: "plan",
                      at: sixteenMinutesAgo + 200,
                      data: JSON.stringify({ steps: [{ title: "Comparing solar quotes", status: "in_progress" }] }),
                    },
                  ]
                : [];
          return {
            job,
            bot: "pol",
            owner: ADA,
            role: "general",
            state: "running",
            tainted: true,
            steps: 1,
            tokens: 25,
            plan: mode === "plan" ? [{ title: "Comparing solar quotes", status: "in_progress" }] : [],
            events: [...baseEvents, ...extra],
          };
        }
        return {};
      },
    },
  });
  seedCoordinator(device);
  try {
    await device.settle();
    const model = device.model<DemosModel>("demos");
    const activeRoot = new Context();
    root = activeRoot;
    await activeRoot.use(ViewService);
    await activeRoot.use(renderer);
    await activeRoot.use(locale);
    const frame = await framed(activeRoot);
    await activeRoot.use(client);
    await activeRoot.use(guarded({ apply: (c: Context) => void c.provide("model.demos", model) }, "demos"));
    await vi.waitFor(() => expect(hasMainEntry(activeRoot, "demos")).toBe(true));
    frame.open("demos");
    const { box } = frame;

    await model.commands.open.run({ job });
    const shimmer = () => box.querySelector(".dm-thinking-row .dm-shimmer-text")?.textContent;
    await vi.waitFor(() => expect(shimmer()).toBe("Thinking carefully"));
    expect(box.querySelector(".dm-thinking-elapsed")).toBeNull();
    expect(shimmer()).not.toMatch(/min|分钟/);

    mode = "tool";
    await model.commands.open.run({ job });
    await vi.waitFor(() => expect(shimmer()).toBe("Searching the web"));
    expect(box.querySelector(".dm-thinking-elapsed")).toBeNull();

    mode = "plan";
    await model.commands.open.run({ job });
    await vi.waitFor(() => expect(shimmer()).toBe("Comparing solar quotes"));
    expect(box.querySelector(".dm-thinking-elapsed")).toBeNull();

    expect(box.querySelector(".dm-capsule-lock")).toBeNull();
    (box.querySelector(".dm-plus-btn") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(box.querySelector(".dm-plus-popover")).not.toBeNull());
    expect(box.textContent).not.toContain("Web Locked");
    const webBtn = [...box.querySelectorAll(".dm-plus-popover button")].find((b) =>
      b.textContent?.includes("Web Search"),
    ) as HTMLButtonElement;
    expect(webBtn.disabled).toBe(false);

    await model.commands.dispatch.run({ ask: "Search latest prices", bot: "pol", web: true });
    expect(startCalls.at(-1)?.uses).toEqual(["records", "blobs", "vision", "web", "art"]);
  } finally {
    device.dispose();
  }
});
