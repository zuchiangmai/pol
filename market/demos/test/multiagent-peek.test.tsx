// @vitest-environment happy-dom

import { start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import type { description } from "@pol/contract/svc/agent";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import type { NamesSnapshot } from "@pol/ui/helpers";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import type { Ret, ValueMap } from "@pol/zu";
import { Context } from "cordis";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import { InlineEscalatedTaskCard, WorkRoomStage } from "../src/client/work.tsx";
import * as demos from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";
import type { DemosCtx } from "../src/studio.ts";
import { projectHomeTurns } from "../src/turns.ts";
import { testNames } from "./names.ts";

type AgentSnapshot = Ret<typeof description, "get">;

const ME = "did:zu:coordinator-a";
const PEER_COORD = "did:zu:coordinator-b";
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
      agent: async (call, input): Promise<ValueMap> => {
        if (call === "state") return { key: "ok" };
        if (call === "mail-list") return { items: [] };
        if (call === "get" && input.job === parentJob) {
          return {
            job: parentJob,
            bot: "pol",
            owner: ME,
            role: "general",
            state: "done",
            steps: 3,
            tokens: 40,
            text: "Terminology and workshop schedule verified.",
            events: parentEvents,
          };
        }
        if (call === "say" || call === "start") {
          dispatched.push({ call, ...input });
          return { job: parentJob, bot: "pol", owner: ME, role: "general", state: "done", steps: 4, tokens: 50, events: parentEvents };
        }
        return { jobs: [], bots: [], memories: [], routines: [] };
      },
    },
  });
  await device.settle();
  const model = device.model<DemosModel>("demos");
  await model.commands.saveBot.run({ id: "reviewer", name: "Reviewer" });
  await model.commands.configure.run({ bot: "pol" });
  await model.commands.open.run({ job: parentJob });
  await device.settle();

  const projected = projectHomeTurns(model.sources.state.getSnapshot().active);
  expect(JSON.stringify(projected)).not.toMatch(/Use coordinator|Friday workshop/);
  const collab = projected.find((t) => t.kind === "collaboration");
  if (collab?.kind !== "collaboration") throw new Error("Expected collaboration turn");
  expect(collab.readTurns?.("reviewer", { owner: ME, bot: "pol" })).toEqual([
    { request: "Verify terminology for city council.", answer: "Use coordinator instead of council." },
    { request: "Confirm the Friday workshop time.", answer: "Friday workshop starts at 14:00." },
  ]);
  expect(collab.readTurns?.("reviewer", { owner: "did:zu:other", bot: "pol" })).toBeUndefined();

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
  expect(JSON.parse(String(dispatched[0]?.collaborators))).toMatchObject([{ id: "reviewer", name: "Reviewer" }]);
});

test("multi-round subagents exchanges fold into readTurns and optimistic mid-turn steer shows Queued before committing as Steered", async () => {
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
  ];

  const device = start(demos, {
    me: ME,
    city: CITY,
    roles: ["coordinator"],
    services: {
      agent: async (call, input): Promise<ValueMap> => {
        if (call === "state") return { key: "ok" };
        if (call === "mail-list") return { items: [] };
        if (call === "get" && input.job === job) {
          return { job, bot: "pol", owner: ME, role: "general", state: "running", steps: 2, tokens: 20, events };
        }
        if (call === "say") {
          await new Promise<void>((resolve) => {
            releaseSay = resolve;
          });
          return { job, bot: "pol", owner: ME, role: "general", state: "running" };
        }
        return { jobs: [], bots: [], memories: [], routines: [] };
      },
    },
  });
  await device.settle();
  const model = device.model<DemosModel>("demos");
  await model.commands.saveBot.run({ id: "reader", name: "Reader" });
  await model.commands.configure.run({ bot: "pol" });
  await model.commands.open.run({ job });
  await device.settle();

  const turns = projectHomeTurns(model.sources.state.getSnapshot().active);
  const collabs = turns.filter((t) => t.kind === "collaboration");
  expect(collabs).toHaveLength(1);
  expect(collabs[0]?.readTurns?.("reader", { owner: ME, bot: "pol" })).toEqual([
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

  await vi.waitFor(() => {
    const pill = box.querySelector("[data-steer-status='queued']");
    if (!pill) throw new Error("Waiting for Queued ack pill");
    expect(pill.textContent).toBe("Queued");
  });
  releaseSay?.();
});

test("TasksPeek renders above HomeComposer for active child tasks, opens Task Thread with live steps, steers background child jobs, and tags mid-turn steer pills + pluralized working assistants", async () => {
  await applyLanguages(["en"]);
  const sayCalls: ValueMap[] = [];
  const watches: {
    job: string;
    after: number;
    next: (frame: AgentSnapshot) => void | Promise<void>;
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
      const agent = ctx["svc.agent"];
      if (!agent) throw new Error("Missing agent service");
      demos.apply({
        ...ctx,
        "svc.agent": {
          ...agent,
          watch(_method, input, next) {
            const stream = { job: input.job, after: Number(input.after), next, closed: false };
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
      agent: async (call, input): Promise<ValueMap> => {
        if (call === "state") return { key: "ok" };
        if (call === "mail-list") return { items: [] };
        if (call === "get" && input.job === parentJob) {
          return {
            job: parentJob,
            bot: "pol",
            owner: ME,
            role: "general",
            state: "running",
            ask: "Research venues and draft the invite.",
            steps: 2,
            tokens: 30,
            events: parentEvents,
          };
        }
        if (call === "get" && input.job === childA) {
          return {
            job: childA,
            bot: "pol",
            owner: ME,
            role: "editor",
            state: "running",
            ask: "Check accessible venues",
            steps: 1,
            tokens: 15,
            plan: [{ title: "Compare three venues", status: "in_progress" }],
            events: childAEvents,
          };
        }
        if (call === "get" && input.job === childB) {
          return {
            job: childB,
            bot: "pol",
            owner: ME,
            role: "editor",
            state: "queued",
            ask: "Draft invitation copy",
            steps: 0,
            tokens: 0,
            events: childBEvents,
          };
        }
        if (call === "say") {
          sayCalls.push(input);
          return { job: String(input.job), bot: "pol", owner: ME, role: "editor", state: "running" };
        }
        if (call === "start") {
          sayCalls.push({ call: "start", ...input });
          return { job: "steered-followup", bot: "pol", owner: ME, role: "general", state: "running", steps: 1, tokens: 5, events: [] };
        }
        return { jobs: [], bots: [], memories: [], routines: [] };
      },
    },
  });
  await device.settle();
  const model = device.model<DemosModel>("demos");
  await model.commands.saveBot.run({ id: "reader", name: "Reader" });
  await model.commands.saveBot.run({ id: "reviewer", name: "Reviewer" });
  await model.commands.configure.run({ bot: "pol" });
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
    const btn = box.querySelector<HTMLButtonElement>("[data-tasks-peek-trigger='pol']");
    if (!btn?.textContent?.includes("2 active tasks")) throw new Error("Waiting for 2 active tasks trigger");
    return btn;
  });
  expect(peekTrigger.textContent).toContain("Pol · 2 active tasks");
  expect(box.querySelector(".dm-dock-foot")).not.toBeNull();

  const steerBadges = box.querySelectorAll("[data-steer-status='steered']");
  expect(steerBadges).toHaveLength(1);
  expect(steerBadges[0]?.textContent).toBe("Steered");

  const workingStatus = box.querySelector('.dm-participants[role="status"]');
  expect(workingStatus?.textContent).toContain("Reader and Reviewer are working…");

  peekTrigger.click();
  const threadSheet = await vi.waitFor(() => {
    const el = document.querySelector<HTMLElement>("[data-tasks-peek-sheet='pol']");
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
  expect(steerInput.value).toBe("");
  expect(cardA?.querySelector("[data-steer-status='steered']")?.textContent).toBe("Steered");
});

test("WorkRoomStage and InlineEscalatedTaskCard render read-only Waiting on {name} status cards for non-target coordinators and interactive approval controls for the targeted coordinator", () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const reactRoot = createRoot(host);
  onTestFinished(() => {
    reactRoot.unmount();
    host.remove();
  });

  const directory: Readonly<Record<string, { readonly name: string; readonly handle: string }>> = {
    [ME]: { name: "Ada", handle: "ada" },
    [PEER_COORD]: { name: "Grace", handle: "grace" },
  };
  const names: NamesSnapshot = {
    ...testNames,
    of: (did, fallback) => directory[did]?.name ?? fallback ?? did,
    handle: (did) => directory[did]?.handle,
  };
  const t = ((key: string, vars?: Record<string, unknown>) =>
    vars ? key.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? "")) : key) as Parameters<typeof WorkRoomStage>[0]["t"];
  const go = vi.fn();
  const actWork = vi.fn(async () => ({ ok: false as const }));

  const snap = {
    ready: true,
    mode: "agent",
    connection: "ready",
    busy: false,
    webEnabled: true,
    me: ME,
    city: CITY,
    cityClosed: false,
    canManageCity: true,
    scope: "self",
    activeBot: { id: "pol", name: "Pol", icon: "tholos:emerald", scope: "self", role: "general", prompt: "", plugins: [], updatedAt: 0 },
    bots: [{ id: "pol", name: "Pol", icon: "tholos:emerald", scope: "self", role: "general", prompt: "", plugins: [], updatedAt: 0 }],
    deletedBots: [],
    managedBotIds: [],
    botStatuses: {},
    memories: [],
    routines: [],
    plugins: [],
    disabledPlugins: [],
    pinnedBots: [],
    hiddenBots: [],
    unreadBots: [],
    botOrder: [],
    libraryTasks: [],
    starredItems: [],
    tasks: [],
    receipts: [],
  } as const;

  const baseTask = {
    id: "task-1",
    title: "Verify keynote slides",
    summary: "Two slide decks match the talk.",
    revision: 3,
    agent: "Slides",
    contributors: [],
    event: "ev-1",
    stage: "Review",
    status: "waiting_review",
    updatedAt: 100,
    mine: false,
    coordinator: PEER_COORD,
  };

  flushSync(() => {
    reactRoot.render(
      <div>
        <WorkRoomStage
          roomId="room-1"
          data={{
            primary: "pol",
            consent: true,
            coordinators: [PEER_COORD],
            tasks: [baseTask],
            editorial: [],
            items: [
              {
                id: "room-1",
                taskId: "task-1",
                title: "Verify keynote slides",
                summary: "Two slide decks match the talk.",
                bot: "pol",
                state: "waiting_review",
                active: false,
                canReturn: false,
                revision: 3,
                messages: [{ name: "Slides", text: "Please confirm deck B.", at: 10, role: "agent" }],
              },
            ],
          }}
          waiting={false}
          failed={false}
          onRetry={() => {}}
          actWork={actWork}
          snap={snap}
          names={names}
          go={go}
          t={t}
        />
        <InlineEscalatedTaskCard task={baseTask} me={ME} coordinators={[PEER_COORD]} names={names} actWork={actWork} go={go} t={t} />
      </div>,
    );
  });

  const stage = host.querySelector<HTMLElement>("[data-work-stage='room-1']");
  expect(stage?.textContent).toContain("Waiting on Grace to review…");
  expect(stage?.textContent).not.toContain("Closed");
  expect(Array.from(stage?.querySelectorAll("button") ?? []).map((b) => b.textContent)).toEqual(["Open Task"]);

  const inlineWaiting = host.querySelector<HTMLElement>("[data-handoff-task='task-1']");
  expect(inlineWaiting?.getAttribute("data-waiting-coordinator")).toBe(PEER_COORD);
  expect(inlineWaiting?.textContent).toContain("Waiting on Grace to review…");
  expect(Array.from(inlineWaiting?.querySelectorAll("button") ?? []).map((b) => b.textContent)).toEqual(["Open Board"]);

  const myTask = { ...baseTask, mine: true, coordinator: ME };
  flushSync(() => {
    reactRoot.render(
      <InlineEscalatedTaskCard task={myTask} me={ME} coordinators={[PEER_COORD]} names={names} actWork={actWork} go={go} t={t} />,
    );
  });

  const inlineMine = host.querySelector<HTMLElement>("[data-handoff-task='task-1']");
  expect(inlineMine?.hasAttribute("data-waiting-coordinator")).toBe(false);
  expect(inlineMine?.textContent).not.toContain("Waiting on");
  expect(Array.from(inlineMine?.querySelectorAll("button") ?? []).map((b) => b.textContent)).toEqual([
    "Approve",
    "Stop Task",
    "Open Board",
    "Transfer",
  ]);
});
