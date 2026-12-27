// @vitest-environment happy-dom

import { start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import type { NamesSnapshot } from "@pol/ui/helpers";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import type { ValueMap } from "@pol/zu";
import { Context } from "cordis";
import { flushSync } from "react-dom";
import { expect, onTestFinished, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import * as demos from "../src/index.ts";
import type { CachedJobMeta, DemosModel, DemosTurnEntry, TurnCachePort } from "../src/model.ts";
import type { RemoteThreadSubscribeSnapshot } from "../src/remote.ts";
import type { DemosCtx } from "../src/studio.ts";
import { projectHomeTurns } from "../src/turns.ts";
import { eventsToEntries, makeWireMessage, wireStateFromTest } from "./test-entries.ts";

function createSeededTurnCache(
  jobs: readonly CachedJobMeta[],
  entriesByJob: Readonly<Record<string, readonly DemosTurnEntry[]>>,
): TurnCachePort {
  return {
    async loadJobs() {
      return jobs;
    },
    async loadLatestEntries(_cityDid, job) {
      return entriesByJob[job] ?? [];
    },
    async appendEntries() {},
    async putJob() {},
    async deleteJob() {},
  };
}

const ME = "did:zu:coordinator-a";
const PEER_COORD = "did:zu:coordinator-b";
const THIRD_COORD = "did:zu:coordinator-c";
const CITY = "did:zu:city";

const ev = (seq: number, kind: string, data: object, at = 1000 + seq * 100) => ({
  seq,
  kind,
  at,
  data: JSON.stringify(data),
});

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
  flushSync(() => {
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function selectOptionValue(el: HTMLSelectElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(el, value);
  flushSync(() => {
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function provideCoordinatorNames(root: Context): void {
  const directory: Readonly<Record<string, { readonly name: string; readonly handle: string }>> = {
    [ME]: { name: "Ada", handle: "ada" },
    [PEER_COORD]: { name: "Grace", handle: "grace" },
    [THIRD_COORD]: { name: "Lin", handle: "lin" },
  };
  const svc: Pick<NamesSnapshot, "of" | "handle" | "didOfHandle" | "known"> = {
    of: (did, fallback) => directory[did]?.name ?? fallback ?? did,
    handle: (did) => directory[did]?.handle,
    didOfHandle: (handle) => Object.entries(directory).find(([, entry]) => entry.handle === handle)?.[0],
    known: () => Object.keys(directory),
  };
  root.provide("names");
  (root as unknown as { names: typeof svc }).names = svc;
}

test("multi-turn peer exchanges fold securely without JSON leaks, render a View-only sheet, and Continue Together seeds @Peer + context into composer", async () => {
  await applyLanguages(["en"]);
  const dispatched: ValueMap[] = [];
  const parentJob = "job-peer-multi";

  const parentEvents = [
    ev(1, "user", { inChat: true, text: "Coordinate terminology and dates with Reviewer." }),
    ev(2, "tool_call", {
      callId: "m1",
      tool: "pol_assistant_mail",
      input: { action: "draft", kind: "ask", bot: "reviewer", text: "Verify terminology for city council." },
    }),
    ev(3, "tool_result", {
      callId: "m1",
      tool: "pol_assistant_mail",
      result: { id: "mail-1", bot: "reviewer", state: "replied", reply: "Use coordinator instead of council." },
    }),
    ev(4, "tool_call", {
      callId: "m2",
      tool: "pol_assistant_mail",
      input: { action: "draft", kind: "ask", bot: "reviewer", text: "Confirm the Friday workshop time." },
    }),
    ev(5, "tool_result", {
      callId: "m2",
      tool: "pol_assistant_mail",
      result: { id: "mail-2", bot: "reviewer", state: "replied", reply: "Friday workshop starts at 14:00." },
    }),
    ev(6, "done", { verified: true, text: "Terminology and workshop schedule verified." }),
  ];

  const device = start(demos, {
    me: ME,
    city: CITY,
    roles: ["coordinator"],
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-get" && input.threadId === parentJob) {
          const afterSeq = Number(input.afterSeq ?? 0);
          const messages = [
            makeWireMessage({
              threadId: parentJob,
              seq: 1,
              role: "user",
              at: 1100,
              blocks: [{ kind: "text", text: "Coordinate terminology and dates with Reviewer." }],
            }),
            makeWireMessage({
              threadId: parentJob,
              seq: 6,
              role: "bot",
              at: 1600,
              blocks: [{ kind: "text", text: "Terminology and workshop schedule verified." }],
            }),
          ];
          return {
            thread: {
              threadId: parentJob,
              botId: "demos",
              ownerDid: ME,
              title: "Coordinate terminology and dates with Reviewer.",
              state: "idle",
              tokens: 40,
              artifactCount: 0,
              createdAt: 1100,
              updatedAt: 1600,
            },
            messages: messages.filter((m) => Number(m.seq) > afterSeq),
            cursor: 6,
            hasMoreBefore: false,
            queued: [],
          } as unknown as ValueMap;
        }
        if (call === "threads-send") {
          dispatched.push({ call, ...input });
          return { threadId: parentJob, state: "idle" };
        }
        if (call === "threads-list") return { threads: [] };
        if (call === "bots-list") return { bots: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "routines-list") return { routines: [] };
        return {};
      },
    },
  });
  await device.settle();
  const model = device.model<DemosModel>("demos");
  await model.commands.saveBot.run({ id: "reviewer", name: "Reviewer" });
  await model.commands.configure.run({ bot: "demos" });
  model.registerTurnCache?.(
    createSeededTurnCache(
      [
        {
          cityDid: CITY,
          job: parentJob,
          bot: "demos",
          owner: ME,
          scope: "self",
          role: "general",
          state: "done",
          ask: "Coordinate terminology and dates with Reviewer.",
          steps: 3,
          tokens: 40,
          text: "Terminology and workshop schedule verified.",
          inChat: true,
          plan: [],
          checkpoints: [],
          deliverables: [],
          createdAt: 1100,
          updatedAt: 1600,
        },
      ],
      { [parentJob]: eventsToEntries(parentEvents) },
    ),
  );
  await device.settle();
  await model.commands.open.run({ job: parentJob });
  await device.settle();

  const projected = projectHomeTurns(model.sources.state.getSnapshot().active);
  expect(JSON.stringify(projected)).not.toMatch(/Use coordinator|Friday workshop/);
  const collab = projected.find((t) => t.kind === "collaboration");
  if (collab?.kind !== "collaboration") throw new Error("Expected collaboration turn");
  expect(collab.readTurns?.("reviewer", { owner: ME, bot: "demos" })).toEqual([
    { request: "Verify terminology for city council.", answer: "Use coordinator instead of council." },
    { request: "Confirm the Friday workshop time.", answer: "Friday workshop starts at 14:00." },
  ]);
  expect(collab.readTurns?.("reviewer", { owner: "did:zu:other", bot: "demos" })).toBeUndefined();

  const root = new Context();
  onTestFinished(async () => {
    await root.fiber.dispose();
    device.dispose();
  });
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  root.layout.page({ key: "demos", exact: ["/demos"], prefixes: ["/demos/"], title: () => undefined });
  await root.use(client);
  await root.use(guarded({ apply: (ctx: Context) => void ctx.provide("model.demos", model) }, "demos"));
  await vi.waitFor(() => expect(hasMainEntry(root, "demos")).toBe(true));
  root.layout.go("/demos");

  const { box } = frame;
  const trigger = await vi.waitFor(() => {
    const btn = box.querySelector<HTMLButtonElement>("button.dm-participant");
    if (!btn) throw new Error("Missing peer participant button");
    return btn;
  });
  expect(trigger.textContent).toContain("Reviewer");
  trigger.click();

  const sheet = await vi.waitFor(() => {
    const el = document.querySelector<HTMLElement>("[data-exchange-sheet='reviewer']");
    if (!el) throw new Error("Missing peer exchange sheet");
    return el;
  });
  expect(sheet.getAttribute("data-exchange-turns")).toBe("2");
  expect(sheet.textContent).toContain("View-only");
  expect(sheet.textContent).toContain("Verify terminology for city council.");
  expect(sheet.textContent).toContain("Use coordinator instead of council.");
  expect(sheet.textContent).toContain("Confirm the Friday workshop time.");
  expect(sheet.textContent).toContain("Friday workshop starts at 14:00.");

  const continueBtn = sheet.querySelector<HTMLButtonElement>("[data-continue-together='reviewer']");
  expect(continueBtn?.textContent).toBe("Continue Together");
  continueBtn?.click();

  await vi.waitFor(() => expect(document.querySelector("[data-exchange-sheet='reviewer']")).toBeNull());
  const composer = box.querySelector<HTMLTextAreaElement>(".dm-capsule-input");
  expect(composer?.value).toContain("@Reviewer ");
  expect(composer?.value).toContain("Friday workshop starts at 14:00.");

  box.querySelector<HTMLFormElement>("form.dm-composer-wrap")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(dispatched.length).toBeGreaterThanOrEqual(1));
  expect(dispatched[0]).toMatchObject({
    call: "threads-send",
    threadId: parentJob,
    bot: "demos",
    owner: ME,
    text: expect.stringContaining("@Reviewer "),
  });
});

test("Continue Together preserves existing unsent composer draft text, shifts existing @ mention bindings cleanly, and avoids duplicating @Peer on repeat clicks", async () => {
  await applyLanguages(["en"]);
  const dispatched: ValueMap[] = [];
  const parentJob = "job-peer-preserve-draft";

  const parentEvents = [
    ev(1, "user", { inChat: true, text: "Coordinate terminology and dates with Reviewer." }),
    ev(2, "tool_call", {
      callId: "m1",
      tool: "pol_assistant_mail",
      input: { action: "draft", kind: "ask", bot: "reviewer", text: "Confirm the Friday workshop time." },
    }),
    ev(3, "tool_result", {
      callId: "m1",
      tool: "pol_assistant_mail",
      result: { id: "mail-1", bot: "reviewer", state: "replied", reply: "Friday workshop starts at 14:00." },
    }),
    ev(4, "done", { verified: true, text: "Workshop schedule verified." }),
  ];

  const device = start(demos, {
    me: ME,
    city: CITY,
    roles: ["coordinator"],
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-get" && input.threadId === parentJob) {
          const afterSeq = Number(input.afterSeq ?? 0);
          const messages = [
            makeWireMessage({
              threadId: parentJob,
              seq: 1,
              role: "user",
              at: 1100,
              blocks: [{ kind: "text", text: "Coordinate terminology and dates with Reviewer." }],
            }),
            makeWireMessage({
              threadId: parentJob,
              seq: 4,
              role: "bot",
              at: 1400,
              blocks: [{ kind: "text", text: "Workshop schedule verified." }],
            }),
          ];
          return {
            thread: {
              threadId: parentJob,
              botId: "demos",
              ownerDid: ME,
              title: "Coordinate terminology and dates with Reviewer.",
              state: "idle",
              tokens: 30,
              artifactCount: 0,
              createdAt: 1100,
              updatedAt: 1400,
            },
            messages: messages.filter((m) => Number(m.seq) > afterSeq),
            cursor: 4,
            hasMoreBefore: false,
            queued: [],
          } as unknown as ValueMap;
        }
        if (call === "threads-send") {
          dispatched.push({ call, ...input });
          return { threadId: parentJob, state: "idle" };
        }
        if (call === "threads-list") return { threads: [] };
        if (call === "bots-list") return { bots: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "routines-list") return { routines: [] };
        return {};
      },
    },
  });
  await device.settle();
  const model = device.model<DemosModel>("demos");
  await model.commands.saveBot.run({ id: "reviewer", name: "Reviewer" });
  await model.commands.saveBot.run({ id: "writer", name: "Writer" });
  await model.commands.configure.run({ bot: "demos" });
  model.registerTurnCache?.(
    createSeededTurnCache(
      [
        {
          cityDid: CITY,
          job: parentJob,
          bot: "demos",
          owner: ME,
          scope: "self",
          role: "general",
          state: "done",
          ask: "Coordinate terminology and dates with Reviewer.",
          steps: 2,
          tokens: 30,
          text: "Workshop schedule verified.",
          inChat: true,
          plan: [],
          checkpoints: [],
          deliverables: [],
          createdAt: 1100,
          updatedAt: 1400,
        },
      ],
      { [parentJob]: eventsToEntries(parentEvents) },
    ),
  );
  await device.settle();
  await model.commands.open.run({ job: parentJob });
  await device.settle();

  const root = new Context();
  onTestFinished(async () => {
    await root.fiber.dispose();
    device.dispose();
  });
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  root.layout.page({ key: "demos", exact: ["/demos"], prefixes: ["/demos/"], title: () => undefined });
  await root.use(client);
  await root.use(guarded({ apply: (ctx: Context) => void ctx.provide("model.demos", model) }, "demos"));
  await vi.waitFor(() => expect(hasMainEntry(root, "demos")).toBe(true));
  root.layout.go("/demos");

  const { box } = frame;
  const composer = await vi.waitFor(() => {
    const el = box.querySelector<HTMLTextAreaElement>("textarea.dm-capsule-input");
    if (!el) throw new Error("Missing composer textarea");
    return el;
  });

  const typeInComposer = (value: string, caret = value.length): void => {
    composer.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(composer, value);
    composer.setSelectionRange(caret, caret);
    flushSync(() => {
      composer.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

  typeInComposer("@Wri");
  const writerOption = await vi.waitFor(() => {
    const btn = box.querySelector<HTMLButtonElement>('[data-mention="bot:writer"]');
    if (!btn) throw new Error("Missing @Writer mention option");
    return btn;
  });
  flushSync(() => writerOption.click());
  expect(composer.value).toBe("@Writer ");

  typeInComposer("@Writer Also check appendix B.");
  expect(Array.from(box.querySelectorAll(".dm-mention-mirror mark")).map((m) => m.textContent)).toEqual(["@Writer"]);

  const trigger = await vi.waitFor(() => {
    const btn = box.querySelector<HTMLButtonElement>("button.dm-participant");
    if (!btn) throw new Error("Missing peer participant button");
    return btn;
  });
  trigger.click();

  const clickContinueTogether = async (): Promise<void> => {
    const sheet = await vi.waitFor(() => {
      const el = document.querySelector<HTMLElement>("[data-exchange-sheet='reviewer']");
      if (!el) throw new Error("Missing peer exchange sheet");
      return el;
    });
    const continueBtn = sheet.querySelector<HTMLButtonElement>("[data-continue-together='reviewer']");
    if (!continueBtn) throw new Error("Missing Continue Together button");
    continueBtn.click();
    await vi.waitFor(() => expect(document.querySelector("[data-exchange-sheet='reviewer']")).toBeNull());
  };

  await clickContinueTogether();

  expect(composer.value).toBe("@Reviewer (Friday workshop starts at 14:00.) @Writer Also check appendix B.");
  expect(Array.from(box.querySelectorAll(".dm-mention-mirror mark")).map((m) => m.textContent)).toEqual(["@Reviewer", "@Writer"]);

  trigger.click();
  await clickContinueTogether();
  expect(composer.value).toBe("@Reviewer (Friday workshop starts at 14:00.) @Writer Also check appendix B.");
  expect(Array.from(box.querySelectorAll(".dm-mention-mirror mark")).map((m) => m.textContent)).toEqual(["@Reviewer", "@Writer"]);

  box.querySelector<HTMLFormElement>("form.dm-composer-wrap")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(dispatched.length).toBeGreaterThanOrEqual(1));
  expect(dispatched[0]).toMatchObject({
    call: "threads-send",
    threadId: parentJob,
    bot: "demos",
    owner: ME,
    text: "@Reviewer (Friday workshop starts at 14:00.) @Writer Also check appendix B.",
  });

  await vi.waitFor(() => expect(composer.value).toBe(""));
  typeInComposer("@Rev");
  const reviewerOption = await vi.waitFor(() => {
    const btn = box.querySelector<HTMLButtonElement>('[data-mention="bot:reviewer"]');
    if (!btn) throw new Error("Missing @Reviewer mention option");
    return btn;
  });
  flushSync(() => reviewerOption.click());
  typeInComposer("@Reviewer @Wri");
  const writerOption2 = await vi.waitFor(() => {
    const btn = box.querySelector<HTMLButtonElement>('[data-mention="bot:writer"]');
    if (!btn) throw new Error("Missing @Writer mention option");
    return btn;
  });
  flushSync(() => writerOption2.click());
  typeInComposer("@Reviewer @Writer Check room 204.");
  expect(Array.from(box.querySelectorAll(".dm-mention-mirror mark")).map((m) => m.textContent)).toEqual(["@Reviewer", "@Writer"]);

  trigger.click();
  await clickContinueTogether();
  expect(composer.value).toBe("@Reviewer (Friday workshop starts at 14:00.) @Writer Check room 204.");
  expect(Array.from(box.querySelectorAll(".dm-mention-mirror mark")).map((m) => m.textContent)).toEqual(["@Reviewer", "@Writer"]);
});

function userWrapOf(box: HTMLElement, text: string): HTMLElement | undefined {
  return Array.from(box.querySelectorAll<HTMLElement>(".dm-user-wrap")).find((el) => el.textContent?.includes(text));
}

function expectQuietBubble(wrap: HTMLElement | undefined): void {
  expect(wrap).toBeDefined();
  expect(wrap?.querySelector(".dm-badge")).toBeNull();
  expect(wrap?.textContent).not.toMatch(/Queued|Steered/);
}

test.each(["running", "queued"] as const)("subagent rounds fold into readTurns and steers stay plain while %s", async (taskState) => {
  await applyLanguages(["en"]);
  let releaseSay: (() => void) | undefined;
  const job = "job-subagent-queued";
  const events = [
    ev(1, "user", { inChat: true, text: "Check section 1 and citations." }),
    ev(2, "tool_call", {
      callId: "s1",
      tool: "subagents",
      input: { mode: "parallel", botIds: ["reader"], tasks: ["Summarize section 1."] },
    }),
    ev(3, "tool_result", {
      callId: "s1",
      tool: "subagents",
      result: { results: [{ bot: "reader", name: "Reader", status: "completed", result: "Section 1 covers water meters." }] },
    }),
    ev(4, "tool_call", {
      callId: "s2",
      tool: "subagents",
      input: { mode: "parallel", botIds: ["reader"], tasks: ["Verify the three footnotes."] },
    }),
    ev(5, "tool_result", {
      callId: "s2",
      tool: "subagents",
      result: { results: [{ bot: "reader", name: "Reader", status: "completed", result: "All three footnotes match." }] },
    }),
    ev(6, "steer", { text: "Keep the footnote numbering." }),
  ];

  const device = start(demos, {
    me: ME,
    city: CITY,
    roles: ["coordinator"],
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-get" && input.threadId === job) {
          const afterSeq = Number(input.afterSeq ?? 0);
          const messages = [
            makeWireMessage({
              threadId: job,
              seq: 1,
              role: "user",
              at: 1100,
              blocks: [{ kind: "text", text: "Check section 1 and citations." }],
            }),
            makeWireMessage({
              threadId: job,
              seq: 6,
              role: "user",
              at: 1600,
              blocks: [{ kind: "text", text: "Keep the footnote numbering." }],
            }),
          ];
          return {
            thread: {
              threadId: job,
              botId: "demos",
              ownerDid: ME,
              title: "Check section 1 and citations.",
              state: wireStateFromTest(taskState),
              tokens: 20,
              artifactCount: 0,
              createdAt: 1100,
              updatedAt: 1600,
            },
            messages: messages.filter((m) => Number(m.seq) > afterSeq),
            cursor: 6,
            hasMoreBefore: false,
            queued: [],
            ...(taskState === "queued" ? { live: { phase: "queued" } } : {}),
          } as unknown as ValueMap;
        }
        if (call === "threads-send") {
          await new Promise<void>((resolve) => {
            releaseSay = resolve;
          });
          return { threadId: job, state: "running" };
        }
        if (call === "threads-list") return { threads: [] };
        if (call === "bots-list") return { bots: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "routines-list") return { routines: [] };
        return {};
      },
    },
  });
  await device.settle();
  const model = device.model<DemosModel>("demos");
  await model.commands.saveBot.run({ id: "reader", name: "Reader" });
  await model.commands.configure.run({ bot: "demos" });
  model.registerTurnCache?.(
    createSeededTurnCache(
      [
        {
          cityDid: CITY,
          job,
          bot: "demos",
          owner: ME,
          scope: "self",
          role: "general",
          state: taskState,
          ask: "Check section 1 and citations.",
          steps: 2,
          tokens: 20,
          inChat: true,
          plan: [],
          checkpoints: [],
          deliverables: [],
          createdAt: 1100,
          updatedAt: 1600,
        },
      ],
      { [job]: eventsToEntries(events) },
    ),
  );
  await device.settle();
  await model.commands.open.run({ job });
  await device.settle();

  const turns = projectHomeTurns(model.sources.state.getSnapshot().active);
  const collabs = turns.filter((t) => t.kind === "collaboration");
  expect(collabs).toHaveLength(1);
  expect(collabs[0]?.readTurns?.("reader", { owner: ME, bot: "demos" })).toEqual([
    { request: "Summarize section 1.", answer: "Section 1 covers water meters." },
    { request: "Verify the three footnotes.", answer: "All three footnotes match." },
  ]);

  const root = new Context();
  onTestFinished(async () => {
    releaseSay?.();
    await root.fiber.dispose();
    device.dispose();
  });
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  root.layout.page({ key: "demos", exact: ["/demos"], prefixes: ["/demos/"], title: () => undefined });
  await root.use(client);
  await root.use(guarded({ apply: (ctx: Context) => void ctx.provide("model.demos", model) }, "demos"));
  await vi.waitFor(() => expect(hasMainEntry(root, "demos")).toBe(true));
  root.layout.go("/demos");

  const { box } = frame;
  const composer = await vi.waitFor(() => {
    const el = box.querySelector<HTMLTextAreaElement>(".dm-capsule-input");
    if (!el) throw new Error("Missing composer");
    return el;
  });
  setInputValue(composer, "Also check appendix table B.");
  box.querySelector<HTMLFormElement>("form.dm-composer-wrap")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

  expectQuietBubble(userWrapOf(box, "Keep the footnote numbering."));
  const pending = await vi.waitFor(() => {
    const wrap = userWrapOf(box, "Also check appendix table B.");
    if (!wrap) throw new Error("Waiting for optimistic bubble");
    return wrap;
  });
  expect(pending.getAttribute("aria-busy")).toBe("true");
  expectQuietBubble(pending);
  releaseSay?.();
});

test("TasksPeek renders above HomeComposer for active child tasks, opens Task Thread with live steps, steers background child jobs without badges, and keeps mid-turn steers as plain bubbles + pluralized working assistants", async () => {
  await applyLanguages(["en"]);
  const sayCalls: ValueMap[] = [];
  const watches: {
    threadId: string;
    after: number;
    next: (frame: RemoteThreadSubscribeSnapshot) => void | Promise<void>;
    closed: boolean;
  }[] = [];

  const parentJob = "parent-multi";
  const childA = "child-research";
  const childB = "child-draft";

  const parentEvents = [
    ev(1, "user", { inChat: true, text: "Research venues and draft the invite." }),
    ev(2, "delegation", { child: childA }),
    ev(3, "delegation", { child: childB }),
    ev(4, "steer", { text: "Prioritize wheelchair-accessible halls." }),
    ev(5, "tool_call", {
      callId: "sub-live",
      tool: "subagents",
      input: { mode: "parallel", botIds: ["reader", "reviewer"], tasks: ["Read notes", "Check dates"] },
    }),
  ];

  const childAEvents = [
    ev(1, "user", { text: "Check accessible venues" }),
    ev(2, "routine", { manual: true, followUp: true, parentJob, name: "Check accessible venues" }),
    ev(3, "tool_call", { callId: "web-1", tool: "web_search", input: { query: "accessible halls" } }),
  ];

  const childBEvents = [
    ev(1, "user", { text: "Draft invitation copy" }),
    ev(2, "routine", { manual: true, followUp: true, parentJob, name: "Draft invitation copy" }),
  ];

  const app = {
    ...demos,
    apply(ctx: DemosCtx) {
      const agent = ctx["svc.demos"];
      if (!agent) throw new Error("Missing agent service");
      demos.apply({
        ...ctx,
        "svc.demos": {
          ...agent,
          watch(_method, input, next, _end) {
            const after =
              "afterEventSeq" in input && input.afterEventSeq !== undefined
                ? Number(input.afterEventSeq)
                : "afterSeq" in input && input.afterSeq !== undefined
                  ? Number(input.afterSeq)
                  : 0;
            const push = (frame: RemoteThreadSubscribeSnapshot) =>
              (next as (view: RemoteThreadSubscribeSnapshot) => void | Promise<void>)(frame);
            const stream = { threadId: input.threadId, after, next: push, closed: false };
            watches.push(stream);
            return () => {
              stream.closed = true;
            };
          },
        },
      });
    },
  };

  const device = start(app, {
    me: ME,
    city: CITY,
    roles: ["coordinator"],
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-get" && input.threadId === parentJob) {
          const afterSeq = Number(input.afterSeq ?? 0);
          const messages = [
            makeWireMessage({
              threadId: parentJob,
              seq: 1,
              role: "user",
              at: 1100,
              blocks: [{ kind: "text", text: "Research venues and draft the invite." }],
            }),
            makeWireMessage({
              threadId: parentJob,
              seq: 4,
              role: "user",
              at: 1400,
              blocks: [{ kind: "text", text: "Prioritize wheelchair-accessible halls." }],
            }),
          ];
          return {
            thread: {
              threadId: parentJob,
              botId: "demos",
              ownerDid: ME,
              title: "Research venues and draft the invite.",
              state: "running",
              tokens: 30,
              artifactCount: 0,
              createdAt: 1100,
              updatedAt: 1500,
            },
            messages: messages.filter((m) => Number(m.seq) > afterSeq),
            cursor: 5,
            hasMoreBefore: false,
            queued: [],
            live: {
              phase: "tool",
              tools: [{ callId: "sub-live", name: "subagents", status: "running", participants: ["reader", "reviewer"] }],
            },
          } as unknown as ValueMap;
        }
        if (call === "threads-get" && input.threadId === childA) {
          const afterSeq = Number(input.afterSeq ?? 0);
          const messages = [
            makeWireMessage({
              threadId: childA,
              seq: 1,
              role: "user",
              at: 1100,
              blocks: [{ kind: "text", text: "Check accessible venues" }],
            }),
          ];
          return {
            thread: {
              threadId: childA,
              botId: "demos",
              ownerDid: ME,
              title: "Check accessible venues",
              state: "running",
              tokens: 15,
              artifactCount: 0,
              createdAt: 1100,
              updatedAt: 1300,
            },
            messages: messages.filter((m) => Number(m.seq) > afterSeq),
            cursor: 3,
            hasMoreBefore: false,
            queued: [],
            live: {
              phase: "tool",
              tools: [{ callId: "web-1", name: "web_search", status: "running" }],
            },
          } as unknown as ValueMap;
        }
        if (call === "threads-get" && input.threadId === childB) {
          const afterSeq = Number(input.afterSeq ?? 0);
          const messages = [
            makeWireMessage({
              threadId: childB,
              seq: 1,
              role: "user",
              at: 1100,
              blocks: [{ kind: "text", text: "Draft invitation copy" }],
            }),
          ];
          return {
            thread: {
              threadId: childB,
              botId: "demos",
              ownerDid: ME,
              title: "Draft invitation copy",
              state: "running",
              tokens: 0,
              artifactCount: 0,
              createdAt: 1100,
              updatedAt: 1200,
            },
            messages: messages.filter((m) => Number(m.seq) > afterSeq),
            cursor: 2,
            hasMoreBefore: false,
            queued: [],
            live: { phase: "queued" },
          } as unknown as ValueMap;
        }
        if (call === "threads-create") {
          return {
            thread: {
              threadId: "steered-followup",
              botId: "demos",
              ownerDid: ME,
              title: "",
              state: "running",
              tokens: 0,
              artifactCount: 0,
              createdAt: 1600,
              updatedAt: 1600,
            },
          };
        }
        if (call === "threads-send") {
          sayCalls.push({ call, ...input });
          return { threadId: String(input.threadId ?? "steered-followup"), state: "running" };
        }
        if (call === "threads-list") return { threads: [] };
        if (call === "bots-list") return { bots: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "routines-list") return { routines: [] };
        return {};
      },
    },
  });
  await device.settle();
  const model = device.model<DemosModel>("demos");
  await model.commands.saveBot.run({ id: "reader", name: "Reader" });
  await model.commands.saveBot.run({ id: "reviewer", name: "Reviewer" });
  await model.commands.configure.run({ bot: "demos" });
  model.registerTurnCache?.(
    createSeededTurnCache(
      [
        {
          cityDid: CITY,
          job: parentJob,
          bot: "demos",
          owner: ME,
          scope: "self",
          role: "general",
          state: "running",
          ask: "Research venues and draft the invite.",
          steps: 2,
          tokens: 30,
          inChat: true,
          delegatedChildren: [childA, childB],
          plan: [],
          checkpoints: [],
          deliverables: [],
          createdAt: 1100,
          updatedAt: 1500,
        },
        {
          cityDid: CITY,
          job: childA,
          bot: "demos",
          owner: ME,
          scope: "self",
          role: "editor",
          state: "running",
          ask: "Check accessible venues",
          steps: 1,
          tokens: 15,
          inChat: false,
          plan: [{ title: "Compare three venues", status: "in_progress" }],
          checkpoints: [],
          deliverables: [],
          createdAt: 1100,
          updatedAt: 1300,
        },
        {
          cityDid: CITY,
          job: childB,
          bot: "demos",
          owner: ME,
          scope: "self",
          role: "editor",
          state: "queued",
          ask: "Draft invitation copy",
          steps: 0,
          tokens: 0,
          inChat: false,
          plan: [],
          checkpoints: [],
          deliverables: [],
          createdAt: 1100,
          updatedAt: 1200,
        },
      ],
      {
        [parentJob]: eventsToEntries(parentEvents),
        [childA]: eventsToEntries(childAEvents),
        [childB]: eventsToEntries(childBEvents),
      },
    ),
  );
  await device.settle();
  await model.commands.open.run({ job: parentJob });
  await device.settle();

  const root = new Context();
  onTestFinished(async () => {
    await root.fiber.dispose();
    device.dispose();
  });
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  root.layout.page({ key: "demos", exact: ["/demos"], prefixes: ["/demos/"], title: () => undefined });
  await root.use(client);
  await root.use(guarded({ apply: (ctx: Context) => void ctx.provide("model.demos", model) }, "demos"));
  await vi.waitFor(() => expect(hasMainEntry(root, "demos")).toBe(true));
  root.layout.go("/demos");

  const { box } = frame;

  const peekTrigger = await vi.waitFor(() => {
    const btn = box.querySelector<HTMLButtonElement>("[data-tasks-peek-trigger='demos']");
    if (!btn?.textContent?.includes("2 active tasks")) throw new Error("Waiting for 2 active tasks trigger");
    return btn;
  });
  expect(peekTrigger.textContent).toContain("Demos · 2 active tasks");
  expect(box.querySelector(".dm-dock-foot")).not.toBeNull();

  expectQuietBubble(userWrapOf(box, "Prioritize wheelchair-accessible halls."));

  const workingStatus = box.querySelector('.dm-participants[role="status"]');
  expect(workingStatus?.textContent).toContain("Reader and Reviewer are working…");

  peekTrigger.click();
  const threadSheet = await vi.waitFor(() => {
    const el = document.querySelector<HTMLElement>("[data-tasks-peek-sheet='demos']");
    if (!el) throw new Error("Missing Task Thread sheet");
    return el;
  });
  expect(document.querySelector(".dm-tasks-peek-sheet")?.textContent).toContain("Task Thread");

  const cardA = threadSheet.querySelector<HTMLElement>(`[data-peek-task='${childA}']`);
  const cardB = threadSheet.querySelector<HTMLElement>(`[data-peek-task='${childB}']`);
  expect(cardA?.textContent).toContain("Check accessible venues");
  expect(cardA?.textContent).toContain("Searching the web");
  expect(cardA?.textContent).toContain("Compare three venues");
  expect(cardB?.textContent).toContain("Draft invitation copy");
  expect(cardB?.textContent).toContain("Task queued");

  const steerInput = cardA?.querySelector<HTMLInputElement>("input.dm-tasks-peek-input");
  if (!steerInput) throw new Error("Missing inline steering input on child task");
  setInputValue(steerInput, "Include step-free entrance photos.");

  const sendBtn = Array.from(cardA?.querySelectorAll<HTMLButtonElement>("button") ?? []).find((b) => b.textContent === "Send");
  expect(sendBtn?.disabled).toBe(false);
  sendBtn?.click();

  await vi.waitFor(() => expect(sayCalls.length).toBeGreaterThanOrEqual(1));
  expect(sayCalls[0]).toMatchObject({ call: "threads-send", text: "Include step-free entrance photos." });
  await vi.waitFor(() => expect(steerInput.value).toBe(""));
  expect(cardA?.textContent).not.toContain("Steered");
});

test("unassigned open city tasks (owner === '') never render Waiting on banners and preserve full approval controls in 1-coordinator and 3-coordinator cities through real createWork", async () => {
  await applyLanguages(["en"]);
  const acts: ValueMap[] = [];
  let coordinators = [ME];
  let inlineStatus = "waiting_review";
  let inlineRevision = 2;
  let roomTaskStatus = "waiting_review";
  let roomTaskRevision = 1;

  const device = start(demos, {
    me: ME,
    city: CITY,
    roles: ["coordinator"],
    services: {
      demos: async (call): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-list") return { threads: [] };
        if (call === "bots-list") return { bots: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "routines-list") return { routines: [] };
        return {};
      },
      workflow: async (method, input): Promise<ValueMap> => {
        if (method === "act") {
          acts.push(input);
          if (input.action === "approve" && input.id === "task-unassigned") {
            inlineStatus = "completed";
            inlineRevision += 1;
          }
          if (input.action === "approve" && input.id === "task-room-unassigned") {
            roomTaskStatus = "completed";
            roomTaskRevision += 1;
          }
        }
        return {
          board: {
            city: CITY,
            me: ME,
            primary: "demos",
            consent: true,
            coordinators,
            agents: [{ id: "slides", name: "Slides", status: "active" }],
            editorial: [],
            tasks: [
              {
                id: "task-unassigned",
                owner: "",
                title: "Verify open city slides",
                roomId: "",
                summary: "Unassigned review awaiting any coordinator.",
                status: inlineStatus,
                stage: "Review",
                agentId: "slides",
                href: "",
                charges: [],
                revision: inlineRevision,
                updatedAt: 10,
              },
              {
                id: "task-room-unassigned",
                owner: "",
                title: "Check open room transcript",
                roomId: "room-unassigned",
                summary: "Unassigned room awaiting review.",
                status: roomTaskStatus,
                stage: "Review",
                agentId: "slides",
                href: "",
                charges: [],
                revision: roomTaskRevision,
                updatedAt: 11,
              },
            ],
            rooms: [
              {
                id: "room-unassigned",
                owner: ME,
                taskId: "task-room-unassigned",
                bot: "demos",
                state: roomTaskStatus === "completed" ? "closed" : "waiting_review",
                messages: [{ author: "slides", role: "agent", text: "Confirm transcript section 2.", at: 1 }],
              },
            ],
          },
        };
      },
    },
  });
  await device.settle();
  const model = device.model<DemosModel>("demos");

  const root = new Context();
  onTestFinished(async () => {
    await root.fiber.dispose();
    device.dispose();
  });
  provideCoordinatorNames(root);
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  root.layout.page({ key: "demos", exact: ["/demos"], prefixes: ["/demos/"], title: () => undefined });
  await root.use(client);
  await root.use(guarded({ apply: (ctx: Context) => void ctx.provide("model.demos", model) }, "demos"));
  await vi.waitFor(() => expect(hasMainEntry(root, "demos")).toBe(true));
  root.layout.go("/demos");

  const { box } = frame;
  const card1 = await vi.waitFor(() => {
    const el = box.querySelector<HTMLElement>("[data-handoff-task='task-unassigned']");
    if (!el) throw new Error("Missing unassigned inline task card in 1-coordinator city");
    return el;
  });
  expect(card1.hasAttribute("data-waiting-coordinator")).toBe(false);
  expect(box.querySelectorAll("[data-waiting-coordinator]")).toHaveLength(0);
  expect(card1.textContent).not.toContain("Waiting on");
  expect(Array.from(card1.querySelectorAll("button")).map((b) => b.textContent)).toContain("Approve");
  expect(Array.from(card1.querySelectorAll("button")).map((b) => b.textContent)).toContain("Stop Task");

  coordinators = [ME, PEER_COORD, THIRD_COORD];
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => {
    const select = box.querySelector<HTMLSelectElement>("[data-handoff-task='task-unassigned'] select[aria-label='Coordinator']");
    if (!select || select.options.length < 4) throw new Error("Waiting for 3-coordinator transfer list");
    return select;
  });
  const card3 = box.querySelector<HTMLElement>("[data-handoff-task='task-unassigned']");
  expect(card3?.hasAttribute("data-waiting-coordinator")).toBe(false);
  expect(box.querySelectorAll("[data-waiting-coordinator]")).toHaveLength(0);
  expect(card3?.textContent).not.toContain("Waiting on");

  Array.from(card3?.querySelectorAll<HTMLButtonElement>("button") ?? [])
    .find((b) => b.textContent === "Approve")
    ?.click();
  const confirmInline = await vi.waitFor(() => {
    const btn = Array.from(box.querySelectorAll<HTMLButtonElement>("[data-handoff-task='task-unassigned'] button")).find(
      (b) => b.textContent === "Confirm Approval",
    );
    if (!btn) throw new Error("Missing Confirm Approval on unassigned inline card");
    return btn;
  });
  confirmInline.click();
  await vi.waitFor(() => expect(acts).toMatchObject([{ action: "approve", id: "task-unassigned", revision: 2, confirmed: true }]));
  await vi.waitFor(() => expect(box.querySelector("[data-handoff-task='task-unassigned']")).toBeNull());

  root.layout.go("/demos?room=room-unassigned");
  const stage = await vi.waitFor(() => {
    const el = box.querySelector<HTMLElement>("[data-work-stage='room-unassigned']");
    if (!el?.textContent?.includes("Confirm transcript section 2.")) throw new Error("Waiting for unassigned work room stage");
    return el;
  });
  expect(stage.querySelector("[data-waiting-coordinator]")).toBeNull();
  expect(stage.textContent).not.toContain("Waiting on");
  Array.from(stage.querySelectorAll<HTMLButtonElement>("button"))
    .find((b) => b.textContent === "Approve")
    ?.click();
  const confirmStage = await vi.waitFor(() => {
    const btn = Array.from(stage.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent === "Confirm Approval");
    if (!btn) throw new Error("Missing Confirm Approval in unassigned WorkRoomStage");
    return btn;
  });
  confirmStage.click();
  await vi.waitFor(() =>
    expect(acts).toMatchObject([
      { action: "approve", id: "task-unassigned", revision: 2, confirmed: true },
      { action: "approve", id: "task-room-unassigned", revision: 1, confirmed: true },
    ]),
  );
});

test("assigned city tasks (owner === PEER_COORD) in a 3-coordinator city resolve Waiting on {name}, suppress Approve/Decline, and execute Transfer to 3rd coordinator or self-takeover end-to-end through real createWork", async () => {
  await applyLanguages(["en"]);
  const acts: ValueMap[] = [];
  const coordinators = [ME, PEER_COORD, THIRD_COORD];
  const tasksState: Record<string, { owner: string; status: string; revision: number }> = {
    "task-assigned": { owner: PEER_COORD, status: "waiting_review", revision: 3 },
    "task-room-assigned": { owner: PEER_COORD, status: "waiting_review", revision: 5 },
  };

  const device = start(demos, {
    me: ME,
    city: CITY,
    roles: ["coordinator"],
    services: {
      demos: async (call): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-list") return { threads: [] };
        if (call === "bots-list") return { bots: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "routines-list") return { routines: [] };
        return {};
      },
      workflow: async (method, input): Promise<ValueMap> => {
        if (method === "act") {
          acts.push(input);
          const entry = tasksState[String(input.id)];
          if (!entry || Number(input.revision) !== entry.revision) throw new Error("Revision mismatch");
          if (input.action === "transfer") {
            const next = String(input.coordinator ?? "");
            if (!next || next === entry.owner || !coordinators.includes(next)) throw new Error("Invalid transfer target");
            entry.owner = next;
            entry.revision += 1;
          } else if (input.action === "approve" || input.action === "defer") {
            if (entry.owner && entry.owner !== ME) throw new Error("Transfer this task before deciding.");
            entry.owner = ME;
            entry.status = "completed";
            entry.revision += 1;
          }
        }
        const inlineTask = tasksState["task-assigned"]!;
        const roomTask = tasksState["task-room-assigned"]!;
        return {
          board: {
            city: CITY,
            me: ME,
            primary: "demos",
            consent: true,
            coordinators,
            agents: [{ id: "slides", name: "Slides", status: "active" }],
            editorial: [],
            tasks: [
              {
                id: "task-assigned",
                owner: inlineTask.owner,
                title: "Verify keynote slides",
                roomId: "",
                summary: "Two slide decks match the talk.",
                status: inlineTask.status,
                stage: "Review",
                agentId: "slides",
                href: "",
                charges: [],
                revision: inlineTask.revision,
                updatedAt: 100,
              },
              {
                id: "task-room-assigned",
                owner: roomTask.owner,
                title: "Review panel sources",
                roomId: "room-assigned",
                summary: "Confirm panel deck B.",
                status: roomTask.status,
                stage: "Review",
                agentId: "slides",
                href: "",
                charges: [],
                revision: roomTask.revision,
                updatedAt: 101,
              },
            ],
            rooms: [
              {
                id: "room-assigned",
                owner: ME,
                taskId: "task-room-assigned",
                bot: "demos",
                state: roomTask.status === "completed" ? "closed" : "waiting_review",
                messages: [{ author: "slides", role: "agent", text: "Please confirm deck B.", at: 10 }],
              },
            ],
          },
        };
      },
    },
  });
  await device.settle();
  const model = device.model<DemosModel>("demos");

  const root = new Context();
  onTestFinished(async () => {
    await root.fiber.dispose();
    device.dispose();
  });
  provideCoordinatorNames(root);
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  root.layout.page({ key: "demos", exact: ["/demos"], prefixes: ["/demos/"], title: () => undefined });
  await root.use(client);
  await root.use(guarded({ apply: (ctx: Context) => void ctx.provide("model.demos", model) }, "demos"));
  await vi.waitFor(() => expect(hasMainEntry(root, "demos")).toBe(true));
  root.layout.go("/demos");

  const { box } = frame;
  const waitingCard = await vi.waitFor(() => {
    const el = box.querySelector<HTMLElement>("[data-handoff-task='task-assigned']");
    if (!el) throw new Error("Missing assigned peer task card");
    return el;
  });
  expect(waitingCard.getAttribute("data-waiting-coordinator")).toBe(PEER_COORD);
  expect(waitingCard.textContent).toContain("Waiting on Grace to review…");
  expect(box.querySelector("[data-bot-id='demos'] .dm-dock-dot[data-presence='attention']")).toBeNull();
  const waitingButtons = Array.from(waitingCard.querySelectorAll("button")).map((b) => b.textContent);
  expect(waitingButtons).toEqual(["Open Board", "Transfer"]);
  expect(waitingButtons).not.toContain("Approve");
  expect(waitingButtons).not.toContain("Decline");
  expect(waitingButtons).not.toContain("Stop Task");

  const inlineSelect = waitingCard.querySelector<HTMLSelectElement>("select[aria-label='Coordinator']");
  if (!inlineSelect) throw new Error("Missing Transfer coordinator select on waiting inline card");
  expect(Array.from(inlineSelect.options).map((o) => o.value)).toEqual(["", ME, THIRD_COORD]);
  expect(Array.from(inlineSelect.options).map((o) => o.textContent)).toEqual(["Choose Coordinator", "Ada", "Lin"]);

  selectOptionValue(inlineSelect, THIRD_COORD);
  Array.from(waitingCard.querySelectorAll<HTMLButtonElement>("button"))
    .find((b) => b.textContent === "Transfer")
    ?.click();

  const cardAfterThird = await vi.waitFor(() => {
    const el = box.querySelector<HTMLElement>("[data-handoff-task='task-assigned']");
    if (el?.getAttribute("data-waiting-coordinator") !== THIRD_COORD) throw new Error("Waiting for transfer to Lin");
    return el;
  });
  expect(acts[0]).toMatchObject({ action: "transfer", id: "task-assigned", revision: 3, coordinator: THIRD_COORD, confirmed: true });
  expect(cardAfterThird.textContent).toContain("Waiting on Lin to review…");
  const selectAfterThird = cardAfterThird.querySelector<HTMLSelectElement>("select[aria-label='Coordinator']");
  if (!selectAfterThird) throw new Error("Missing Transfer select after 3rd-coordinator transfer");
  expect(Array.from(selectAfterThird.options).map((o) => o.value)).toEqual(["", ME, PEER_COORD]);

  selectOptionValue(selectAfterThird, ME);
  Array.from(cardAfterThird.querySelectorAll<HTMLButtonElement>("button"))
    .find((b) => b.textContent === "Transfer")
    ?.click();

  const cardTakenOver = await vi.waitFor(() => {
    const el = box.querySelector<HTMLElement>("[data-handoff-task='task-assigned']");
    if (!el || el.hasAttribute("data-waiting-coordinator")) throw new Error("Waiting for self-takeover to clear waiting banner");
    return el;
  });
  expect(acts[1]).toMatchObject({ action: "transfer", id: "task-assigned", revision: 4, coordinator: ME, confirmed: true });
  expect(cardTakenOver.textContent).not.toContain("Waiting on");
  expect(Array.from(cardTakenOver.querySelectorAll("button")).map((b) => b.textContent)).toEqual([
    "Approve",
    "Stop Task",
    "Open Board",
    "Transfer",
  ]);
  const selectMine = cardTakenOver.querySelector<HTMLSelectElement>("select[aria-label='Coordinator']");
  expect(Array.from(selectMine?.options ?? []).map((o) => o.value)).toEqual(["", PEER_COORD, THIRD_COORD]);

  Array.from(cardTakenOver.querySelectorAll<HTMLButtonElement>("button"))
    .find((b) => b.textContent === "Approve")
    ?.click();
  const confirmInline = await vi.waitFor(() => {
    const btn = Array.from(box.querySelectorAll<HTMLButtonElement>("[data-handoff-task='task-assigned'] button")).find(
      (b) => b.textContent === "Confirm Approval",
    );
    if (!btn) throw new Error("Missing Confirm Approval after self-takeover");
    return btn;
  });
  confirmInline.click();
  await vi.waitFor(() => expect(acts[2]).toMatchObject({ action: "approve", id: "task-assigned", revision: 5, confirmed: true }));
  await vi.waitFor(() => expect(box.querySelector("[data-handoff-task='task-assigned']")).toBeNull());

  root.layout.go("/demos?room=room-assigned");
  const roomStage = await vi.waitFor(() => {
    const el = box.querySelector<HTMLElement>("[data-work-stage='room-assigned']");
    if (!el?.textContent?.includes("Please confirm deck B.")) throw new Error("Waiting for assigned work room stage");
    return el;
  });
  expect(roomStage.querySelector("[data-waiting-coordinator]")?.getAttribute("data-waiting-coordinator")).toBe(PEER_COORD);
  expect(roomStage.textContent).toContain("Waiting on Grace to review…");
  expect(roomStage.textContent).not.toContain("Closed");
  expect(Array.from(roomStage.querySelectorAll("button")).map((b) => b.textContent)).toEqual(["Open Task", "Transfer"]);

  const stageSelect = roomStage.querySelector<HTMLSelectElement>("select[aria-label='Coordinator']");
  if (!stageSelect) throw new Error("Missing Transfer select in waiting WorkRoomStage");
  expect(Array.from(stageSelect.options).map((o) => o.value)).toEqual(["", ME, THIRD_COORD]);
  selectOptionValue(stageSelect, ME);
  Array.from(roomStage.querySelectorAll<HTMLButtonElement>("button"))
    .find((b) => b.textContent === "Transfer")
    ?.click();

  await vi.waitFor(() => {
    expect(roomStage.querySelector("[data-waiting-coordinator]")).toBeNull();
    expect(Array.from(roomStage.querySelectorAll("button")).map((b) => b.textContent)).toContain("Approve");
  });
  expect(acts[3]).toMatchObject({ action: "transfer", id: "task-room-assigned", revision: 5, coordinator: ME, confirmed: true });
});
