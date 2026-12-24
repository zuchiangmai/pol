// @vitest-environment happy-dom

import { failure, start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import type { description } from "@pol/contract/svc/agent";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import type { Ret, ValueMap } from "@pol/zu";
import { Context } from "cordis";
import { expect, onTestFinished, test, vi } from "vitest";
import { projectChat } from "../src/chat.ts";
import * as client from "../src/client/index.ts";
import * as demos from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";
import { legacyGetToView, type RemoteAgentViewPayload } from "../src/remote.ts";
import type { DemosCtx } from "../src/studio.ts";
import { projectHomeTurns } from "../src/turns.ts";
import { adaptAgentView } from "./test-entries.ts";

const CITY = "did:zu:cityaaaaaaaaaaaaaaaaaaaa";
const ADA = "did:zu:adaaaaaaaaaaaaaaaaaaaaaa";
const BOB = "did:zu:bobbbbbbbbbbbbbbbbbbbbbb";
const NOW = 1_710_000_000_000;

type AgentSnapshot = Ret<typeof description, "get">;

interface WatchChannel {
  readonly job: string;
  readonly after: number;
  readonly next: (snap: AgentSnapshot) => Promise<void> | void;
  readonly end: (err?: Error) => void;
  closed: boolean;
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (reason?: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

test("optimistic repeated-text steer transitions cleanly through lost receipt to echoed replay while invalidating WeakMap turn and panel-cache handoff projections across reconnect", async () => {
  await applyLanguages(["en"]);
  const job = "dm_opt_mail_cache_1";
  const promptText = "Check voltage & draft handoff";
  const watches: WatchChannel[] = [];
  const sayGate = deferred<ValueMap>();
  let mailListGate: { promise: Promise<void>; resolve: () => void } | undefined;
  let failMailListOnce = false;
  let mailListCalls = 0;
  let serverEvents: AgentSnapshot["events"] = [
    {
      seq: 1,
      kind: "user",
      at: NOW - 2_000,
      requestId: "req_turn_1",
      data: JSON.stringify({ text: promptText, inChat: true }),
    },
    {
      seq: 2,
      kind: "done",
      at: NOW - 1_000,
      data: JSON.stringify({ text: "Initial baseline nominal.", verified: true }),
    },
  ];
  let serverState = "done";
  let serverText = "Initial baseline nominal.";
  let serverMailItems: ValueMap[] = [];
  const capturedSayIds: string[] = [];

  const appWithWatch = {
    ...demos,
    apply(ctx: DemosCtx) {
      const baseAgent = ctx["svc.agent"];
      if (!baseAgent) throw new Error("Missing svc.agent");
      demos.apply({
        ...ctx,
        "svc.agent": {
          ...baseAgent,
          watch(_call, input, next, end) {
            const after = "fromEntryId" in input ? Number(input.fromEntryId ?? 0) : "after" in input ? Number(input.after ?? 0) : 0;
            const push = (snap: AgentSnapshot) =>
              (next as (view: RemoteAgentViewPayload) => void | Promise<void>)(legacyGetToView(String(input.job), snap));
            const ch: WatchChannel = {
              job: String(input.job),
              after,
              next: push,
              end,
              closed: false,
            };
            watches.push(ch);
            if (watches.length > 1) {
              const catchup = serverEvents.filter((e) => Number(e.seq) > after);
              if (catchup.length > 0) {
                queueMicrotask(() => {
                  if (ch.closed) return;
                  void push({
                    job: String(input.job),
                    bot: "demos",
                    owner: ADA,
                    role: "general",
                    state: serverState,
                    steps: 3,
                    tokens: 65,
                    text: serverText,
                    events: catchup,
                  });
                });
              }
            }
            return () => {
              ch.closed = true;
            };
          },
        },
      });
    },
  };

  const firstReadGate = deferred<void>();
  mailListGate = { promise: firstReadGate.promise, resolve: () => firstReadGate.resolve() };

  const device = start(appWithWatch, {
    me: ADA,
    city: CITY,
    roles: ["coordinator"],
    now: NOW,
    services: {
      workflow: async () => ({
        board: {
          city: CITY,
          me: ADA,
          coordinators: [ADA, BOB],
          primary: "demos",
          consent: true,
          agents: [],
          tasks: [],
          editorial: [],
          rooms: [],
        },
      }),
      agent: adaptAgentView(async (call, input): Promise<ValueMap> => {
        if (call === "state") return { key: "ok" };
        if (call === "bots-status") return { bots: [] };
        if (call === "bot-home") {
          return {
            bot: String(input.bot ?? "demos"),
            owner: ADA,
            job,
            state: serverState,
            unread: 0,
            memoryCount: 0,
            routineCount: 0,
            updatedAt: NOW,
          };
        }
        if (call === "routine-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "mail-list") {
          mailListCalls += 1;
          if (mailListGate) {
            const gate = mailListGate;
            mailListGate = undefined;
            await gate.promise;
          }
          if (failMailListOnce) {
            failMailListOnce = false;
            throw failure("offline", "agent/mail-list: disconnected", "agent", "mail-list");
          }
          return { items: [...serverMailItems] };
        }
        if (call === "receipt") {
          const reqId = String(input.requestId ?? "");
          const hit = serverEvents.find((ev) => ev.requestId === reqId);
          if (hit) return { found: true, job, state: serverState, seq: hit.seq };
          return { found: false };
        }
        if (call === "list") {
          return {
            jobs: [
              {
                job,
                bot: "demos",
                owner: ADA,
                role: "general",
                state: serverState,
                ask: promptText,
                steps: 2,
                tokens: 40,
                createdAt: NOW - 2_000,
                updatedAt: NOW,
              },
            ],
          };
        }
        if (call === "get") {
          const after = Number(input.after ?? 0);
          return {
            job,
            bot: "demos",
            owner: ADA,
            role: "general",
            state: serverState,
            steps: 2,
            tokens: 40,
            text: serverText,
            events: serverEvents.filter((e) => Number(e.seq) > after),
          };
        }
        if (call === "say") {
          capturedSayIds.push(String(input.requestId ?? ""));
          return sayGate.promise;
        }
        return {};
      }),
    },
  });

  const root = new Context();
  onTestFinished(async () => {
    firstReadGate.resolve();
    await root.fiber.dispose();
    device.dispose();
  });

  await device.settle();
  const model = device.model<DemosModel>("demos");
  await model.commands.saveBot.run({ id: "ops", name: "Ops", prompt: "Verify electrical voltage." });
  await model.commands.configure.run({ bot: "demos" });
  await model.commands.open.run({ job });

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

  await vi.waitFor(() => expect(box.textContent).toContain("Initial baseline nominal."));

  const activeTurn1 = model.sources.state.getSnapshot().active;
  expect(activeTurn1).toBeDefined();
  const cachedTurns1A = projectHomeTurns(activeTurn1);
  const cachedTurns1B = projectHomeTurns(activeTurn1);
  expect(cachedTurns1A).toBe(cachedTurns1B);
  const cachedChat1A = projectChat(activeTurn1, model.sources.state.getSnapshot().libraryTasks, { owner: ADA, bot: "demos" });
  const cachedChat1B = projectChat(activeTurn1, model.sources.state.getSnapshot().libraryTasks, { owner: ADA, bot: "demos" });
  expect(cachedChat1A.turns).toBe(cachedChat1B.turns);
  expect(cachedChat1A.rows[0]).toBe(cachedChat1B.rows[0]);

  const input = box.querySelector<HTMLTextAreaElement>(".dm-capsule-input");
  if (!input) throw new Error("Missing composer input");
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, promptText);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await vi.waitFor(() => expect(input.value).toBe(promptText));
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

  await vi.waitFor(() => expect(box.querySelector('[aria-busy="true"]')?.textContent).toContain(promptText));
  expect(model.sources.state.getSnapshot().busy).toBe(false);
  expect(box.querySelector('[data-delivery="unknown"]')).toBeNull();
  expect(capturedSayIds).toHaveLength(1);
  const lostReqId = capturedSayIds[0] ?? "";
  expect(lostReqId).not.toBe("");

  sayGate.reject(failure("timeout", "agent/say: lost response after server accept", "agent", "say"));
  await vi.waitFor(() => expect(box.querySelector('[data-delivery="unknown"]')).not.toBeNull());
  expect(box.querySelector('[aria-busy="true"]')).toBeNull();
  expect(box.querySelector('[data-delivery="unknown"]')?.textContent).toContain(promptText);
  expect(box.querySelector('[data-delivery="unknown"]')?.textContent).toContain("Checking delivery…");

  serverState = "running";
  const ev3 = {
    seq: 3,
    kind: "user",
    at: NOW + 100,
    requestId: lostReqId,
    data: JSON.stringify({ text: promptText, inChat: true }),
  };
  const ev5 = {
    seq: 5,
    kind: "tool_call",
    at: NOW + 200,
    data: JSON.stringify({
      callId: "call_mail_ops",
      tool: "assistant_mail",
      input: { action: "draft", bot: "ops", kind: "ask", text: "Check substation voltage" },
    }),
  };
  const ev6 = {
    seq: 6,
    kind: "tool_result",
    at: NOW + 250,
    data: JSON.stringify({
      callId: "call_mail_ops",
      tool: "assistant_mail",
      result: { id: "mail_ops_1", bot: "ops", state: "running" },
    }),
  };
  serverEvents = [...serverEvents, ev3, ev5, ev6];

  await model.commands.open.run({ job });
  await vi.waitFor(() => expect(box.querySelector('[data-delivery="unknown"]')).toBeNull());

  const activeRunning = model.sources.state.getSnapshot().active;
  const turnsWhileMailRunning = projectHomeTurns(activeRunning);
  expect(turnsWhileMailRunning).not.toBe(cachedTurns1A);
  const runningCollab = turnsWhileMailRunning.find((t) => t.kind === "collaboration");
  expect(runningCollab?.kind).toBe("collaboration");
  if (runningCollab?.kind === "collaboration") {
    expect(runningCollab.participants).toMatchObject([{ bot: "ops", status: "working" }]);
  }

  await vi.waitFor(() => expect(watches.some((w) => !w.closed)).toBe(true));
  const liveWatch = watches.findLast((w) => !w.closed);
  if (!liveWatch) throw new Error("Missing active watch channel");

  serverMailItems = [
    {
      id: "mail_cross_1",
      from: ADA,
      to: BOB,
      kind: "handoff",
      text: "Coordinate transformer switchover at 16:00.",
      state: "draft",
      job: "",
      bot: "",
      answer: "",
      reply: "",
      createdAt: NOW + 400,
      updatedAt: NOW + 400,
    },
  ];
  serverState = "done";
  serverText = "Voltage is 231V; drafted handoff for Bob.";
  const ev8 = {
    seq: 8,
    kind: "tool_call",
    at: NOW + 300,
    data: JSON.stringify({
      callId: "call_mail_outbox",
      tool: "assistant_mail",
      input: { action: "outbox", id: "mail_ops_1" },
    }),
  };
  const ev9 = {
    seq: 9,
    kind: "tool_result",
    at: NOW + 350,
    data: JSON.stringify({
      callId: "call_mail_outbox",
      tool: "assistant_mail",
      result: [{ id: "mail_ops_1", to: ADA, kind: "ask", state: "replied", bot: "ops", reply: "Substation holds steady at 231V." }],
    }),
  };
  const ev10 = {
    seq: 10,
    kind: "tool_call",
    at: NOW + 380,
    data: JSON.stringify({
      callId: "call_mail_bob",
      tool: "assistant_mail",
      input: { action: "draft", to: BOB, kind: "handoff", text: "Coordinate transformer switchover at 16:00." },
    }),
  };
  const ev11 = {
    seq: 11,
    kind: "tool_result",
    at: NOW + 400,
    data: JSON.stringify({
      callId: "call_mail_bob",
      tool: "assistant_mail",
      result: { id: "mail_cross_1", state: "draft" },
    }),
  };
  const ev12 = {
    seq: 12,
    kind: "done",
    at: NOW + 450,
    data: JSON.stringify({ text: serverText, verified: true }),
  };
  serverEvents = [...serverEvents, ev8, ev9, ev10, ev11, ev12];

  await liveWatch.next({
    job,
    bot: "demos",
    owner: ADA,
    role: "general",
    state: "done",
    steps: 3,
    tokens: 65,
    text: serverText,
    events: [ev8, ev9, ev10, ev11, ev12],
  });
  await flushMicrotasks();
  firstReadGate.resolve();

  await vi.waitFor(() => expect(box.querySelector('[data-handoff-mail="mail_cross_1"]')).not.toBeNull());
  expect(mailListCalls).toBeGreaterThanOrEqual(2);

  await vi.waitFor(() => expect(model.sources.state.getSnapshot().active?.state).toBe("done"));
  const activeDone = model.sources.state.getSnapshot().active;
  const turnsAfterSettled = projectHomeTurns(activeDone);
  expect(turnsAfterSettled).not.toBe(turnsWhileMailRunning);
  const completedCollab = turnsAfterSettled.find((t) => t.kind === "collaboration");
  expect(completedCollab?.kind).toBe("collaboration");
  if (completedCollab?.kind === "collaboration") {
    expect(completedCollab.participants).toMatchObject([{ bot: "ops", status: "completed" }]);
    expect(completedCollab.read("ops", { owner: ADA, bot: "demos" })).toEqual({
      request: "Check substation voltage",
      answer: "Substation holds steady at 231V.",
    });
  }

  failMailListOnce = true;
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(box.querySelector('[data-handoff-mail="mail_cross_1"]')).toBeNull());

  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(box.querySelector('[data-handoff-mail="mail_cross_1"]')).not.toBeNull());
});

test("double-clicking inline cross-owner Send or concurrently invoking teamAction coalesces to 1 wire mail-act RPC and recovers lost responses via receipt without duplicate letters", async () => {
  await applyLanguages(["en"]);
  const mailActCalls: ValueMap[] = [];
  const committedByRequestId = new Map<string, ValueMap>();
  const mailItemsById = new Map<string, ValueMap>([
    [
      "draft_bob_1",
      {
        id: "draft_bob_1",
        from: ADA,
        to: BOB,
        kind: "handoff",
        text: "Share harbor maintenance window.",
        state: "draft",
        job: "",
        bot: "",
        answer: "",
        reply: "",
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
  ]);

  let approveGate: { promise: Promise<void>; resolve: () => void } | undefined = deferred<void>();
  let dropResponseAfterCommit = false;
  let specialistDispatches = 0;

  const device = start(demos, {
    me: ADA,
    city: CITY,
    roles: ["coordinator"],
    now: NOW,
    services: {
      workflow: async () => ({
        board: {
          city: CITY,
          me: ADA,
          coordinators: [ADA, BOB],
          primary: "demos",
          consent: true,
          agents: [],
          tasks: [],
          editorial: [],
          rooms: [],
        },
      }),
      agent: adaptAgentView(async (call, input): Promise<ValueMap> => {
        if (call === "state") return { key: "ok" };
        if (call === "bots-status") return { bots: [] };
        if (call === "bot-home")
          return { bot: String(input.bot ?? "demos"), owner: ADA, unread: 0, memoryCount: 0, routineCount: 0, updatedAt: NOW };
        if (call === "routine-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "list") return { jobs: [] };
        if (call === "mail-list") return { items: [...mailItemsById.values()] };
        if (call === "receipt") {
          const reqId = String(input.requestId ?? "");
          const committed = committedByRequestId.get(reqId);
          return committed ? { found: true, item: committed } : { found: false };
        }
        if (call === "mail-act") {
          mailActCalls.push(input);
          const reqId = String(input.requestId ?? "");
          const existing = reqId ? committedByRequestId.get(reqId) : undefined;
          if (existing) return { item: existing };

          if (input.action === "approve" && approveGate) {
            const gate = approveGate;
            approveGate = undefined;
            await gate.promise;
          }

          if (input.action === "approve") {
            const targetId = String(input.id ?? "");
            const cur = mailItemsById.get(targetId);
            if (!cur) throw failure("not_found", "Missing draft", "agent", "mail-act");
            const next: ValueMap = { ...cur, state: "pending", updatedAt: NOW + 100 };
            mailItemsById.set(targetId, next);
            if (reqId) committedByRequestId.set(reqId, next);
            if (dropResponseAfterCommit) {
              dropResponseAfterCommit = false;
              throw failure("timeout", "agent/mail-act: lost HTTP response after commit", "agent", "mail-act");
            }
            return { item: next };
          }

          if (input.action === "send") {
            const isSelfSpecialist = input.to === ADA && typeof input.bot === "string" && input.bot.length > 0;
            if (isSelfSpecialist) specialistDispatches += 1;
            const letterId = `letter_${reqId}`;
            const created: ValueMap = {
              id: letterId,
              from: ADA,
              to: String(input.to ?? BOB),
              kind: String(input.kind ?? "ask"),
              text: String(input.text ?? ""),
              state: isSelfSpecialist ? "running" : "pending",
              job: isSelfSpecialist ? `job_${reqId}` : "",
              bot: String(input.bot ?? ""),
              answer: "",
              reply: "",
              createdAt: NOW + 200,
              updatedAt: NOW + 200,
            };
            mailItemsById.set(letterId, created);
            if (reqId) committedByRequestId.set(reqId, created);
            if (dropResponseAfterCommit) {
              dropResponseAfterCommit = false;
              throw failure("timeout", "agent/mail-act: lost HTTP response after commit", "agent", "mail-act");
            }
            return { item: created };
          }
          throw failure("invalid", "Unsupported mail-act", "agent", "mail-act");
        }
        return {};
      }),
    },
  });

  const root = new Context();
  onTestFinished(async () => {
    approveGate?.resolve();
    await root.fiber.dispose();
    device.dispose();
  });

  await device.settle();
  const model = device.model<DemosModel>("demos");
  await model.commands.saveBot.run({ id: "ops", name: "Ops", prompt: "Handle harbor operations." });
  await model.commands.configure.run({ bot: "demos" });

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

  const card = await vi.waitFor(() => {
    const el = box.querySelector<HTMLElement>('[data-handoff-mail="draft_bob_1"]');
    if (!el) throw new Error("Missing inline draft mail card");
    return el;
  });
  const sendBtn = [...card.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "Send");
  if (!sendBtn) throw new Error("Missing Send button on inline draft mail card");

  const gateToRelease = approveGate;
  sendBtn.click();
  sendBtn.click();
  await vi.waitFor(() => expect(mailActCalls).toHaveLength(1));
  gateToRelease?.resolve();

  await vi.waitFor(() => expect(box.querySelector('[data-handoff-mail="draft_bob_1"]')).toBeNull());
  expect(mailActCalls).toHaveLength(1);

  const callsBeforeCrossSend = mailActCalls.length;
  const [crossA, crossB] = await Promise.all([
    model.commands.teamAction.run({
      cityId: CITY,
      owner: ADA,
      action: "send",
      confirmed: true,
      to: BOB,
      kind: "ask",
      text: "Confirm berth 4 clearance?",
    }),
    model.commands.teamAction.run({
      cityId: CITY,
      owner: ADA,
      action: "send",
      confirmed: true,
      to: BOB,
      kind: "ask",
      text: "Confirm berth 4 clearance?",
    }),
  ]);
  expect(crossA.ok).toBe(true);
  expect(crossB.ok).toBe(true);
  expect(mailActCalls.length - callsBeforeCrossSend).toBe(1);
  if (crossA.ok && crossB.ok) {
    expect(crossA.data.id).toBe(crossB.data.id);
  }
  const crossLetters = [...mailItemsById.values()].filter((m) => m.text === "Confirm berth 4 clearance?");
  expect(crossLetters).toHaveLength(1);

  dropResponseAfterCommit = true;
  const callsBeforeSpecialist = mailActCalls.length;
  const lostSpecialist = await model.commands.teamAction.run({
    cityId: CITY,
    owner: ADA,
    action: "send",
    confirmed: true,
    to: ADA,
    bot: "ops",
    kind: "ask",
    text: "Run pump diagnostics",
  });
  expect(lostSpecialist.ok).toBe(false);
  expect(specialistDispatches).toBe(1);
  expect(mailActCalls.length - callsBeforeSpecialist).toBe(1);

  const recoveredSpecialist = await model.commands.teamAction.run({
    cityId: CITY,
    owner: ADA,
    action: "send",
    confirmed: true,
    to: ADA,
    bot: "ops",
    kind: "ask",
    text: "Run pump diagnostics",
  });
  expect(recoveredSpecialist.ok).toBe(true);
  expect(specialistDispatches).toBe(1);
  expect(mailActCalls.length - callsBeforeSpecialist).toBe(1);
});
