// @vitest-environment happy-dom

import { type FakeService, start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import type { ValueMap } from "@pol/zu";
import { Context } from "cordis";
import { expect, onTestFinished, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import * as demos from "../src/index.ts";
import type { CachedJobMeta, DemosModel, DemosTurnEntry, TurnCachePort } from "../src/model.ts";
import { eventsToEntries, makeWireMessage } from "./test-entries.ts";

const me = "did:zu:reviewer";
const city = "did:zu:city";

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function snapshot(status: string, room = true) {
  const task = {
    id: "one",
    owner: me,
    title: "Compare slides",
    roomId: room ? "talk" : "",
    summary: "Conflicting sources",
    status,
    stage: "Check",
    agentId: "slides",
    href: "",
    charges: [],
    revision: 2,
    updatedAt: 1,
  };
  return {
    board: {
      city,
      me,
      coordinators: [me, "did:zu:backup"],
      primary: room ? "demos" : "",
      consent: true,
      agents: [{ id: "slides", name: "Slides", status: "active" }],
      tasks: [task, { ...task, id: "two", roomId: "", owner: "other", status: "waiting_review" }],
      editorial: [],
      rooms: room
        ? [
            {
              id: "talk",
              owner: me,
              taskId: "one",
              bot: "demos",
              state: status === "consulting" ? "open" : "waiting_review",
              messages: [{ author: "slides", role: "agent", text: "Which version?", at: 1 }],
            },
          ]
        : [],
    },
  };
}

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

async function setup(read: FakeService, agent?: FakeService, route = "/demos") {
  await applyLanguages(["en"]);
  const device = start(demos, {
    me,
    city,
    roles: ["coordinator"],
    services: { workflow: read, ...(agent ? { demos: agent } : {}) },
  });
  await device.settle();
  const model = device.model<DemosModel>("demos");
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
  root.layout.go(route);
  const { box } = frame;
  await vi.waitFor(() => expect(box.querySelector(".dm-dock")).toBeTruthy());
  const attentionOn = (selector: string) => box.querySelector(`${selector} .dm-dock-dot[data-presence="attention"]`);
  return { device, model, root, frame, box, attentionOn };
}

test("silent consulting stays out of the sidebar, while an escalated work room appears in Groups with attention and opens in the main stage", async () => {
  let data = snapshot("consulting");
  const acts: ValueMap[] = [];
  const read = vi.fn(async (method: string, input: ValueMap): Promise<ValueMap> => {
    if (method === "act") {
      acts.push(input);
      data = snapshot("completed", false);
    }
    return data;
  });
  const { box, attentionOn } = await setup(read);
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));

  expect(box.querySelector(".dm-mast .dm-work-notice")).toBeNull();
  expect(box.querySelector(".dm-dock-foot [aria-label='Assistant Inbox'], .dm-dock-foot [aria-label='City Work']")).toBeNull();
  expect(box.querySelector("[data-work-room-id='talk']")).toBeNull();
  expect(attentionOn("[data-bot-id='demos']")).toBeNull();
  expect(box.textContent).not.toContain("Which version?");

  data = snapshot("waiting_review");
  window.dispatchEvent(new Event("focus"));
  const roomTile = await vi.waitFor(() => {
    const el = box.querySelector<HTMLButtonElement>("[data-work-room-id='talk']");
    if (!el) throw new Error("Missing escalated work room row");
    return el;
  });
  expect(attentionOn("[data-work-room-id='talk']")).not.toBeNull();
  expect(roomTile.textContent).toContain("Compare slides");
  expect(roomTile.textContent).toContain("Needs attention");
  expect(box.textContent).not.toContain("Which version?");

  roomTile.click();
  const stage = await vi.waitFor(() => {
    const el = box.querySelector<HTMLElement>("[data-work-stage='talk']");
    if (!el) throw new Error("Missing work room stage");
    return el;
  });
  expect(document.querySelector(".ui-sheet")).toBeNull();
  expect(stage.textContent).toContain("Which version?");

  const approveBtn = Array.from(stage.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent === "Approve");
  expect(approveBtn).toBeDefined();
  approveBtn?.click();
  expect(acts).toHaveLength(0);
  const confirmBtn = await vi.waitFor(() => {
    const el = Array.from(stage.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent === "Confirm Approval");
    if (!el) throw new Error("Missing confirm approval");
    return el;
  });
  confirmBtn.click();
  await vi.waitFor(() => expect(acts).toMatchObject([{ action: "approve", id: "one", revision: 2, confirmed: true }]));
});

test("a roomless escalated task renders an inline decision card in mainBot chat without blocking the composer and lights attention on mainBot", async () => {
  let data = snapshot("waiting_review", false);
  const acts: ValueMap[] = [];
  const { box, attentionOn } = await setup(async (method, input) => {
    if (method === "act") {
      acts.push(input);
      data = snapshot("completed", false);
    }
    return data;
  });

  const card = await vi.waitFor(() => {
    const el = box.querySelector<HTMLElement>("[data-handoff-task='one']");
    if (!el) throw new Error("Missing inline task card");
    return el;
  });
  expect(attentionOn("[data-bot-id='demos']")).not.toBeNull();
  expect(card.textContent).toContain("Compare slides");
  expect(card.textContent).toContain("Conflicting sources");

  const composer = box.querySelector<HTMLTextAreaElement>(".dm-capsule-input");
  expect(composer).not.toBeNull();
  expect(composer?.disabled).toBe(false);

  const approve = Array.from(card.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent === "Approve");
  approve?.click();
  expect(acts).toHaveLength(0);
  const confirm = await vi.waitFor(() => {
    const el = Array.from(card.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent === "Confirm Approval");
    if (!el) throw new Error("Missing confirm");
    return el;
  });
  confirm.click();
  await vi.waitFor(() => expect(acts).toMatchObject([{ action: "approve", id: "one", revision: 2, confirmed: true }]));
  await vi.waitFor(() => expect(box.querySelector("[data-handoff-task='one']")).toBeNull());
  expect(attentionOn("[data-bot-id='demos']")).toBeNull();
});

test("only actionable editorial assignments light mainBot attention, ?eventRef selects mainBot, and a disconnected workflow clears quietly", async () => {
  const { board } = snapshot("completed", false);
  const event = {
    event: "ev-one",
    title: "Neighborhood Talk",
    owner: me,
    href: "/archive/e/talk",
    replay: "ready",
    assignment: "review",
    canOpen: true,
    updatedAt: 4,
  };
  const read = vi.fn(
    async (): Promise<ValueMap> => ({
      board: {
        ...board,
        editorial: [
          event,
          { ...event, event: "two", title: "Other host", owner: "other", canOpen: false },
          { ...event, event: "three", title: "Writing", assignment: "writing" },
        ],
      },
    }),
  );
  const { model, device, root, box, attentionOn } = await setup(read);
  await model.commands.saveBot.run({ id: "writer", name: "Writer" });
  await model.commands.configure.run({ bot: "writer", mainBot: "demos" });
  await device.settle();

  await vi.waitFor(() => expect(attentionOn("[data-bot-id='demos']")).not.toBeNull());
  expect(attentionOn("[data-bot-id='writer']")).toBeNull();
  expect(box.querySelector("[data-handoff-editorial]")).toBeNull();

  root.layout.go("/demos?eventRef=ev-one");
  await vi.waitFor(() => expect(model.sources.state.getSnapshot().activeBot.id).toBe("demos"));
  await vi.waitFor(() => expect(box.querySelector("[data-handoff-editorial='ev-one']")?.textContent).toContain("Neighborhood Talk"));
  expect(box.textContent).not.toContain("Other host");
  expect(box.textContent).not.toContain("Writing");

  read.mockRejectedValue(new Error("unavailable"));
  window.dispatchEvent(new Event("online"));
  await vi.waitFor(() => expect(attentionOn("[data-bot-id='demos']")).toBeNull());
  expect(box.querySelector("[data-handoff-editorial]")).toBeNull();
  expect(box.textContent).not.toContain("Couldn’t open city work");
});

test("late responses from another account or another city cannot request attention", async () => {
  const pending = deferred<ValueMap>();
  const read = vi.fn(async (): Promise<ValueMap> => pending.promise);
  const { device, attentionOn, box } = await setup(read);
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  device.as("did:zu:other", []);
  await device.settle();
  await vi.waitFor(() => expect(box.textContent).toContain("Only coordinators can use Assistant."));
  pending.resolve(snapshot("waiting_review", false));
  await device.settle();
  expect(attentionOn("[data-bot-id='demos']")).toBeNull();
  device.as(me, ["coordinator"]);
  const stale = snapshot("waiting_review", false);
  stale.board.city = "did:zu:another";
  read.mockResolvedValue(stale);
  await device.settle();
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  expect(attentionOn("[data-bot-id='demos']")).toBeNull();
});

test("a foreground chat sees new and resolved reviews without polling in the background or stacking slow reads", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const visible = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  onTestFinished(() => {
    visible.mockRestore();
  });
  const read = vi.fn(async () => snapshot("consulting"));
  const { attentionOn } = await setup(read);
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  visible.mockReturnValue(true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(read).toHaveBeenCalledTimes(1);
  visible.mockReturnValue(false);
  const slow = deferred<ReturnType<typeof snapshot>>();
  read.mockReturnValueOnce(slow.promise);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(read).toHaveBeenCalledTimes(2);
  slow.resolve(snapshot("waiting_review", false));
  await vi.waitFor(() => expect(attentionOn("[data-bot-id='demos']")).not.toBeNull());
  read.mockResolvedValue(snapshot("completed", false));
  await vi.advanceTimersByTimeAsync(60_000);
  await vi.waitFor(() => expect(attentionOn("[data-bot-id='demos']")).toBeNull());
});

test("only a verified request in the owner's private conversation can show a result, refresh or unfollow", async () => {
  const job = "personal";
  const id = "a".repeat(64);
  const key = { job, id, bot: "demos", cityId: city };
  const receipt = { job, id, service: "translation", status: "queued", language: "th", href: "https://example.invalid/", updatedAt: 2 };
  const events = [
    { seq: 1, at: 1, kind: "user", data: JSON.stringify({ inChat: true, text: "Add Thai subtitles." }) },
    { seq: 2, at: 2, kind: "tool_result", data: JSON.stringify({ tool: "pol_archive_translate", callId: "call", result: { receipt } }) },
    { seq: 3, at: 3, kind: "done", data: JSON.stringify({ verified: true, text: "Requested." }) },
  ];
  const rpc = vi.fn(async (method: string, _args: ValueMap): Promise<ValueMap> => {
    if (method === "progress") return { receipts: [{ ...receipt }] };
    if (method === "withdraw") return { receipt: { ...receipt, status: "withdrawn" } };
    return snapshot("completed", false);
  });
  const { device, model, box } = await setup(rpc, async (method, args): Promise<ValueMap> => {
    if (method === "settings-get") return { key: "ok" };
    if (method === "threads-get") {
      const afterSeq = Number(args.afterSeq ?? 0);
      const messages = [
        makeWireMessage({ threadId: job, seq: 1, role: "user", at: 1, blocks: [{ kind: "text", text: "Add Thai subtitles." }] }),
        makeWireMessage({ threadId: job, seq: 3, role: "bot", at: 3, blocks: [{ kind: "text", text: "Requested." }] }),
      ];
      return {
        thread: {
          threadId: job,
          botId: "demos",
          ownerDid: me,
          title: "Add Thai subtitles.",
          state: "idle",
          tokens: 5,
          artifactCount: 0,
          createdAt: 1,
          updatedAt: 3,
        },
        messages: messages.filter((m) => Number(m.seq) > afterSeq),
        cursor: 3,
        hasMoreBefore: false,
        queued: [],
      } as unknown as ValueMap;
    }
    if (method === "threads-list") return { threads: [] };
    if (method === "bots-list") return { bots: [] };
    if (method === "memory-list") return { memories: [] };
    if (method === "routines-list") return { routines: [] };
    return {};
  });
  const { commands } = model;
  expect(rpc.mock.calls.some(([method]) => method === "progress")).toBe(false);
  model.registerTurnCache?.(
    createSeededTurnCache(
      [
        {
          cityDid: city,
          job,
          bot: "demos",
          owner: me,
          scope: "self",
          role: "general",
          state: "done",
          ask: "Add Thai subtitles.",
          steps: 1,
          tokens: 5,
          text: "Requested.",
          inChat: true,
          plan: [],
          checkpoints: [],
          deliverables: [],
          createdAt: 1,
          updatedAt: 3,
        },
      ],
      { [job]: eventsToEntries(events) },
    ),
  );
  await device.settle();
  expect((await commands.open.run({ job })).ok).toBe(true);
  const line = () => box.querySelector('.dm-participants[role="status"]');
  const button = (name: string) => Array.from(line()?.querySelectorAll("button") ?? []).find((el) => el.textContent === name);
  await vi.waitFor(() => expect(line()?.textContent).toContain("Queued"));
  expect(rpc).toHaveBeenCalledWith("progress", { job, id });
  expect(button("Open")).toBeUndefined();
  for (const wrong of [{ id: "b".repeat(64) }, { job: "other" }, { bot: "other" }, { cityId: "elsewhere" }]) {
    expect((await commands.serviceProgress.run({ ...key, ...wrong })).ok).toBe(false);
  }
  expect((await commands.unfollowService.run({ ...key, confirmed: false })).ok).toBe(false);
  expect(rpc.mock.calls.filter(([method]) => method !== "snapshot")).toHaveLength(1);
  receipt.status = "completed";
  button("Refresh")?.click();
  await vi.waitFor(() => expect(line()?.textContent).toContain("Unavailable"));
  expect(button("Open")).toBeUndefined();
  receipt.href = "/archive/b/replay";
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(button("Open")).toBeDefined());
  receipt.status = "running";
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(button("Unfollow")).toBeDefined());
  button("Unfollow")?.click();
  await vi.waitFor(() => expect(line()).toBeNull());
  expect(rpc).toHaveBeenCalledWith("withdraw", { id });
  const pending = deferred<ValueMap>();
  rpc.mockImplementationOnce(() => pending.promise);
  const progress = commands.serviceProgress.run(key);
  await vi.waitFor(() => expect(rpc.mock.calls.at(-1)?.[0]).toBe("progress"));
  device.as("did:zu:other", ["coordinator"]);
  await device.settle();
  pending.resolve({ receipts: [{ ...receipt, status: "completed" }] });
  expect((await progress).ok).toBe(false);
  expect(line()).toBeNull();
});

test("archive_transcribe receipt renders Transcript label, omits auto language pill, shows explicit hint, and tracks progress", async () => {
  const job = "personal-tr";
  const id = "b".repeat(64);
  const receipt = { job, id, service: "transcription", status: "running", language: "auto", href: "", updatedAt: 2 };
  const events = [
    { seq: 1, at: 1, kind: "user", data: JSON.stringify({ inChat: true, text: "Transcribe this recording." }) },
    { seq: 2, at: 2, kind: "tool_result", data: JSON.stringify({ tool: "pol_archive_transcribe", callId: "call", result: { receipt } }) },
    { seq: 3, at: 3, kind: "done", data: JSON.stringify({ verified: true, text: "Queued." }) },
  ];
  const rpc = vi.fn(async (method: string): Promise<ValueMap> => {
    if (method === "progress") return { receipts: [{ ...receipt }] };
    if (method === "withdraw") return { receipt: { ...receipt, status: "withdrawn" } };
    return snapshot("completed", false);
  });
  const { device, model, box } = await setup(rpc, async (method, args): Promise<ValueMap> => {
    if (method === "settings-get") return { key: "ok" };
    if (method === "threads-get") {
      const afterSeq = Number(args.afterSeq ?? 0);
      const messages = [
        makeWireMessage({ threadId: job, seq: 1, role: "user", at: 1, blocks: [{ kind: "text", text: "Transcribe this recording." }] }),
        makeWireMessage({ threadId: job, seq: 3, role: "bot", at: 3, blocks: [{ kind: "text", text: "Queued." }] }),
      ];
      return {
        thread: {
          threadId: job,
          botId: "demos",
          ownerDid: me,
          title: "Transcribe this recording.",
          state: "idle",
          tokens: 5,
          artifactCount: 0,
          createdAt: 1,
          updatedAt: 3,
        },
        messages: messages.filter((m) => Number(m.seq) > afterSeq),
        cursor: 3,
        hasMoreBefore: false,
        queued: [],
      } as unknown as ValueMap;
    }
    if (method === "threads-list") return { threads: [] };
    if (method === "bots-list") return { bots: [] };
    if (method === "memory-list") return { memories: [] };
    if (method === "routines-list") return { routines: [] };
    return {};
  });
  const { commands } = model;
  model.registerTurnCache?.(
    createSeededTurnCache(
      [
        {
          cityDid: city,
          job,
          bot: "demos",
          owner: me,
          scope: "self",
          role: "general",
          state: "done",
          ask: "Transcribe this recording.",
          steps: 1,
          tokens: 5,
          text: "Queued.",
          inChat: true,
          plan: [],
          checkpoints: [],
          deliverables: [],
          createdAt: 1,
          updatedAt: 3,
        },
      ],
      { [job]: eventsToEntries(events) },
    ),
  );
  await device.settle();
  expect((await commands.open.run({ job })).ok).toBe(true);
  const line = () => box.querySelector('.dm-participants[role="status"]');
  await vi.waitFor(() => expect(line()?.textContent).toContain("Transcript"));
  expect(line()?.textContent).not.toContain("AUTO");
  expect(line()?.querySelector("bdi")).toBeNull();

  receipt.language = "en";
  receipt.status = "completed";
  receipt.href = "/archive/b/long-talk";
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(line()?.querySelector("bdi")?.textContent).toBe("EN"));
  expect(Array.from(line()?.querySelectorAll("button") ?? []).find((el) => el.textContent === "Open")).toBeDefined();
});

test("reopening demos renders SWR-cached escalated work rooms immediately while per-bot composer drafts persist in localStorage and clear on send", async () => {
  localStorage.clear();
  onTestFinished(() => {
    localStorage.clear();
  });
  let readCount = 0;
  const slowReload = deferred<ValueMap>();
  const read: FakeService = async () => {
    readCount += 1;
    if (readCount >= 2) return slowReload.promise;
    return snapshot("waiting_review", true);
  };
  let started = 0;
  const { device, root, box, attentionOn } = await setup(read, async (method): Promise<ValueMap> => {
    if (method === "settings-get") return { key: "ok" };
    if (method === "threads-send") {
      started += 1;
      return { threadId: `j_${started}`, state: "idle" };
    }
    if (method === "threads-get") {
      return {
        thread: {
          threadId: "j_1",
          botId: "demos",
          ownerDid: me,
          title: "Demos unsent draft",
          state: "idle",
          tokens: 1,
          artifactCount: 0,
          createdAt: 1,
          updatedAt: 1,
        },
        messages: [],
        cursor: 0,
        hasMoreBefore: false,
        queued: [],
      } as unknown as ValueMap;
    }
    if (method === "threads-list") return { threads: [] };
    if (method === "bots-list") return { bots: [] };
    if (method === "memory-list") return { memories: [] };
    if (method === "routines-list") return { routines: [] };
    return {};
  });
  root.layout.page({ key: "away", exact: ["/away"], title: () => undefined });
  await vi.waitFor(() => expect(attentionOn("[data-work-room-id='talk']")).not.toBeNull());

  root.layout.go("/away");
  await vi.waitFor(() => expect(box.querySelector(".dm-dock")).toBeNull());

  root.layout.go("/demos?room=talk");
  await vi.waitFor(() => expect(box.querySelector("[data-work-stage='talk']")?.textContent).toContain("Which version?"));
  expect(box.querySelector("[data-work-room-id='talk']")?.textContent).toContain("Compare slides");
  expect(box.querySelector("[data-work-stage='talk'] [aria-busy='true']")).toBeNull();
  slowReload.resolve(snapshot("waiting_review", true));

  root.layout.go("/demos");
  const { commands } = device.model<DemosModel>("demos");
  expect((await commands.saveBot.run({ id: "writer", name: "Writer" })).ok).toBe(true);
  expect((await commands.configure.run({ bot: "demos" })).ok).toBe(true);
  await device.settle();

  const input = () => box.querySelector<HTMLTextAreaElement>(".dm-capsule-input");
  await vi.waitFor(() => expect(input()).toBeTruthy());
  const setDraft = (value: string) => {
    const el = input();
    if (!el) throw new Error("missing composer input");
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    setter?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };

  setDraft("Demos unsent draft");
  expect(Object.keys(localStorage).some((k) => k.startsWith("demos.draft."))).toBe(true);

  expect((await commands.configure.run({ bot: "writer" })).ok).toBe(true);
  await vi.waitFor(() => expect(input()?.value).toBe(""));
  setDraft("Writer unsent draft");

  expect((await commands.configure.run({ bot: "demos" })).ok).toBe(true);
  await vi.waitFor(() => expect(input()?.value).toBe("Demos unsent draft"));

  box.querySelector<HTMLFormElement>("form.dm-composer-wrap")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(input()?.value).toBe(""));
  expect(Object.values(localStorage).some((v) => String(v).includes("Demos unsent draft"))).toBe(false);
});
