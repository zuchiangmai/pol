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
import { backoffBaseMs, isRetryableError, jitterMs } from "../src/watch.ts";
import { makeWireMessage } from "./test-entries.ts";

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

function botSummary(botId: string, updatedAt: number, extra: Record<string, unknown> = {}): ValueMap {
  return {
    botId,
    ownerDid: ADA,
    agentDid: "did:zu:agent",
    memoryCount: 0,
    routineCount: 0,
    skillCount: 0,
    unread: 0,
    updatedAt,
    ...extra,
  };
}

test("retry policy backs off with jitter and never retries permanent 4xx refusals", () => {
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
});

test("survives 14 consecutive transient busy/offline errors on threads-get and transitions UI out of running on recovery", async () => {
  await applyLanguages(["en"]);
  let getAttempts = 0;
  const job = "dm_reconnect_14";
  const device = start(demosApp, {
    me: ADA,
    city: CITY,
    roles: ["coordinator"],
    now: NOW,
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-list") return { threads: [] };
        if (call === "bots-list") return { bots: [] };
        if (call === "bots-get") {
          return { bot: botSummary(String(input.bot ?? "demos"), NOW), soul: "", memoriesJson: "[]", skillsJson: "[]" };
        }
        if (call === "routines-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "threads-send") return { threadId: job, state: "running" };
        if (call === "threads-get") {
          getAttempts += 1;
          if (getAttempts <= 14) {
            throw getAttempts % 2 === 0
              ? failure("offline", "demos/threads-get: offline", "demos", "threads-get")
              : failure("busy", "demos/threads-get: busy", "demos", "threads-get");
          }
          return {
            thread: {
              threadId: job,
              botId: "demos",
              ownerDid: ADA,
              title: "Audit venue power",
              state: "idle",
              tokens: 80,
              artifactCount: 0,
              createdAt: NOW,
              updatedAt: NOW + 2_000,
            },
            messages: [
              makeWireMessage({ threadId: job, seq: 1, role: "user", at: NOW, blocks: [{ kind: "text", text: "Audit venue power" }] }),
              makeWireMessage({
                threadId: job,
                seq: 2,
                role: "bot",
                at: NOW + 2_000,
                blocks: [{ kind: "text", text: "Completed after fourteen transient failures." }],
              }),
            ],
            cursor: 2,
            hasMoreBefore: false,
            queued: [],
          } as unknown as ValueMap;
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

    const dispatched = await model.commands.dispatch.run({ ask: "Audit venue power", bot: "demos" });
    expect(dispatched.ok).toBe(true);

    await vi.waitFor(() => expect(getAttempts).toBeGreaterThanOrEqual(15));
    await vi.waitFor(() => expect(model.sources.state.getSnapshot().active?.state).toBe("done"));
    await vi.waitFor(() => expect(box.textContent).toContain("Completed after fourteen transient failures."));
    expect(box.querySelector(".dm-thinking-row")).toBeNull();
    expect(device.calls.findLast((c) => c.call === "threads-get" && c.input.threadId === job)?.input.afterSeq).toBeUndefined();
  } finally {
    device.dispose();
  }
});

test("link/state up and browser wake events interrupt parked sleeps without duplicate listeners or after:0 focus refetch storms, and clean up on dispose", async () => {
  await applyLanguages(["en"]);
  let phase: "outage" | "recovered" | "streaming" = "outage";
  let parkedBackoffs = 0;
  let idleReads = 0;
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
              idleReads += 1;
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
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "bots-list") return { bots: [] };
        if (call === "bots-get") {
          return { bot: botSummary(String(input.bot ?? "demos"), NOW), soul: "", memoriesJson: "[]", skillsJson: "[]" };
        }
        if (call === "routines-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "threads-list") {
          if (phase === "outage") {
            return {
              threads: [
                {
                  threadId: backgroundJob,
                  botId: "demos",
                  ownerDid: ADA,
                  title: "Background sync",
                  state: "running",
                  tokens: 10,
                  artifactCount: 0,
                  createdAt: NOW - 1_000,
                  updatedAt: NOW - 500,
                },
              ],
            };
          }
          return {
            threads: [
              {
                threadId: watchedJob,
                botId: "demos",
                ownerDid: ADA,
                title: "Wake check",
                state: "idle",
                tokens: 40,
                artifactCount: 0,
                createdAt: NOW,
                updatedAt: NOW + 1_000,
              },
              {
                threadId: backgroundJob,
                botId: "demos",
                ownerDid: ADA,
                title: "Background sync",
                state: "idle",
                tokens: 35,
                artifactCount: 0,
                createdAt: NOW - 1_000,
                updatedAt: NOW + 900,
              },
            ],
          };
        }
        if (call === "threads-send") {
          const id = phase === "streaming" ? incrementalJob : watchedJob;
          return { threadId: id, state: "running" };
        }
        if (call === "threads-get") {
          const id = String(input.threadId);
          if (phase === "outage") {
            throw failure("offline", "demos/threads-get: offline", "demos", "threads-get");
          }
          if (id === incrementalJob) {
            incrementalGets += 1;
            if (incrementalGets === 1) {
              return {
                thread: {
                  threadId: id,
                  botId: "demos",
                  ownerDid: ADA,
                  title: "Incremental wake",
                  state: "running",
                  tokens: 15,
                  artifactCount: 0,
                  createdAt: NOW,
                  updatedAt: NOW + 100,
                },
                messages: [
                  makeWireMessage({ threadId: id, seq: 1, role: "user", at: NOW, blocks: [{ kind: "text", text: "Incremental wake" }] }),
                  makeWireMessage({
                    threadId: id,
                    seq: 2,
                    role: "bot",
                    at: NOW + 100,
                    blocks: [{ kind: "tool", callId: "t1", tool: "web_search", status: "running" }],
                  }),
                ],
                cursor: 2,
                hasMoreBefore: false,
                queued: [],
              } as unknown as ValueMap;
            }
            return {
              thread: {
                threadId: id,
                botId: "demos",
                ownerDid: ADA,
                title: "Incremental wake",
                state: "idle",
                tokens: 30,
                artifactCount: 0,
                createdAt: NOW,
                updatedAt: NOW + 500,
              },
              messages: [
                makeWireMessage({
                  threadId: id,
                  seq: 3,
                  role: "bot",
                  at: NOW + 500,
                  blocks: [{ kind: "text", text: "Incremental wake finished." }],
                }),
              ],
              cursor: 3,
              hasMoreBefore: false,
              queued: [],
            } as unknown as ValueMap;
          }
          const replyText = id === watchedJob ? "Woke from link/state up." : "Background job reconciled.";
          return {
            thread: {
              threadId: id,
              botId: "demos",
              ownerDid: ADA,
              title: id,
              state: "idle",
              tokens: 40,
              artifactCount: 0,
              createdAt: NOW,
              updatedAt: NOW + 1_000,
            },
            messages: [
              makeWireMessage({ threadId: id, seq: 1, role: "user", at: NOW, blocks: [{ kind: "text", text: id }] }),
              makeWireMessage({ threadId: id, seq: 2, role: "bot", at: NOW + 1_000, blocks: [{ kind: "text", text: replyText }] }),
            ],
            cursor: 2,
            hasMoreBefore: false,
            queued: [],
          } as unknown as ValueMap;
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

    const started = await model.commands.dispatch.run({ ask: "Wake check", bot: "demos" });
    expect(started.ok).toBe(true);
    await vi.waitFor(() => expect(parkedBackoffs).toBeGreaterThanOrEqual(1));
    expect(model.sources.state.getSnapshot().active?.state).toBe("running");

    phase = "recovered";
    (activeRoot as Context & { emit(name: string, ...args: unknown[]): void }).emit("link/state", "up", "down", "https://zuchiangmai.com");

    await vi.waitFor(() => expect(model.sources.state.getSnapshot().active?.state).toBe("done"));
    await vi.waitFor(() => expect(box.textContent).toContain("Woke from link/state up."));
    await vi.waitFor(() => expect(model.sources.state.getSnapshot().tasks.find((t) => t.job === backgroundJob)?.state).toBe("done"));
    expect(box.querySelector(".dm-thinking-row")).toBeNull();

    const callsBeforeVisibility = device.calls.filter((c) => c.call === "threads-list").length;
    const getsBeforeVisibility = device.calls.filter((c) => c.call === "threads-get" && c.input.threadId === watchedJob).length;
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(device.calls.filter((c) => c.call === "threads-list").length).toBe(callsBeforeVisibility + 1));
    await new Promise<void>((r) => setTimeout(r, 15));
    expect(device.calls.filter((c) => c.call === "threads-get" && c.input.threadId === watchedJob).length).toBe(getsBeforeVisibility);

    const listsBeforeFocus = device.calls.filter((c) => c.call === "threads-list").length;
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(device.calls.filter((c) => c.call === "threads-list").length).toBe(listsBeforeFocus + 1));
    await new Promise<void>((r) => setTimeout(r, 15));
    expect(device.calls.filter((c) => c.call === "threads-list").length).toBe(listsBeforeFocus + 1);

    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(device.calls.filter((c) => c.call === "threads-list").length).toBe(listsBeforeFocus + 2));
    await new Promise<void>((r) => setTimeout(r, 15));
    expect(device.calls.filter((c) => c.call === "threads-list").length).toBe(listsBeforeFocus + 2);

    phase = "streaming";
    const startedIncremental = await model.commands.dispatch.run({ ask: "Incremental wake", bot: "demos" });
    expect(startedIncremental.ok).toBe(true);
    await vi.waitFor(() => expect(model.sources.state.getSnapshot().active?.entries?.at(-1)?.entryId).toBe(2));
    expect(incrementalGets).toBe(1);
    expect(idleReads).toBe(0);
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(model.sources.state.getSnapshot().active?.state).toBe("done"));
    const incrementalCalls = device.calls.filter((c) => c.call === "threads-get" && c.input.threadId === incrementalJob);
    expect(incrementalCalls.map((c) => c.input.afterSeq ?? 0)).toEqual([0, 2]);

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

test("live activity row never fabricates client-side elapsed minutes and web search stays unlocked", async () => {
  await applyLanguages(["en"]);
  const sendCalls: ValueMap[] = [];
  let mode: "thinking" | "tool" | "draft" = "thinking";
  const sixteenMinutesAgo = Date.now() - 16 * 60_000;
  const job = "dm_no_fake_clock";

  const device = start(demosApp, {
    me: ADA,
    city: CITY,
    roles: ["coordinator"],
    now: sixteenMinutesAgo,
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-list") return { threads: [] };
        if (call === "bots-list") {
          return {
            bots: [
              botSummary("demos", sixteenMinutesAgo, {
                homeThreadId: job,
                homeState: "running",
                memoryCount: 1,
              }),
            ],
          };
        }
        if (call === "bots-get") {
          return {
            bot: botSummary("demos", sixteenMinutesAgo, {
              homeThreadId: job,
              homeState: "running",
              memoryCount: 1,
            }),
            soul: "",
            memoriesJson: "[]",
            skillsJson: "[]",
          };
        }
        if (call === "routines-list") return { routines: [] };
        if (call === "memory-list") {
          return {
            memories: [{ id: "m1", bot: "demos", topic: "Notes", text: "Private note", updatedAt: sixteenMinutesAgo }],
          };
        }
        if (call === "threads-send") {
          sendCalls.push(input);
          return { threadId: job, state: "running" };
        }
        if (call === "threads-get") {
          const live =
            mode === "tool"
              ? { phase: "tool", tools: [{ callId: "c1", name: "web_search", status: "running" }] }
              : mode === "draft"
                ? { phase: "tool", tools: [{ callId: "c2", name: "deliver_draft", status: "running" }] }
                : { phase: "thinking" };
          return {
            thread: {
              threadId: job,
              botId: "demos",
              ownerDid: ADA,
              title: "Research solar roofs",
              state: "running",
              tokens: 25,
              artifactCount: 0,
              createdAt: sixteenMinutesAgo,
              updatedAt: sixteenMinutesAgo + 200,
            },
            messages: [
              makeWireMessage({
                threadId: job,
                seq: 1,
                role: "user",
                at: sixteenMinutesAgo,
                blocks: [{ kind: "text", text: "Research solar roofs" }],
              }),
            ],
            cursor: 1,
            hasMoreBefore: false,
            queued: [],
            live,
          } as unknown as ValueMap;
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

    mode = "draft";
    await model.commands.open.run({ job });
    await vi.waitFor(() => expect(shimmer()).toBe("Preparing draft"));
    expect(box.querySelector(".dm-thinking-elapsed")).toBeNull();

    expect(box.querySelector(".dm-capsule-lock")).toBeNull();
    (box.querySelector(".dm-plus-btn") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(box.querySelector(".dm-plus-popover")).not.toBeNull());
    expect(box.textContent).not.toContain("Web Locked");
    const webBtn = [...box.querySelectorAll(".dm-plus-popover button")].find((b) =>
      b.textContent?.includes("Web Search"),
    ) as HTMLButtonElement;
    expect(webBtn.disabled).toBe(false);

    await model.commands.dispatch.run({ ask: "Search latest prices", bot: "demos", web: true });
    expect(sendCalls.at(-1)).toMatchObject({ bot: "demos", owner: ADA, text: "Search latest prices" });
  } finally {
    device.dispose();
  }
});
