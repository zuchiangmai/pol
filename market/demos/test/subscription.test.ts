import { failure, start } from "@pol/app-kit/testing";
import type { description } from "@pol/contract/svc/agent";
import type { Ret, ValueMap } from "@pol/zu";
import { expect, onTestFinished, test, vi } from "vitest";
import * as demos from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";
import type { DemosCtx } from "../src/studio.ts";
import { projectHomeTurns } from "../src/turns.ts";

const owner = "did:zu:owner";
const city = "did:zu:city";
type Snapshot = Ret<typeof description, "get">;
interface Stream {
  after: number;
  job: string;
  next: (snapshot: Snapshot) => Promise<void> | void;
  end: (error?: Error) => void;
  closed: boolean;
}

async function setup() {
  const streams: Stream[] = [];
  const approve = vi.fn(async (): Promise<ValueMap> => ({ job: "1", state: "queued" }));
  const say = vi.fn(async (job: string): Promise<ValueMap> => ({ job, state: "running" }));
  const list = vi.fn(async (): Promise<ValueMap> => ({ jobs: [] }));
  const get = vi.fn(async (): Promise<ValueMap> => {
    throw failure("deny");
  });
  const delays: number[] = [];
  let starts = 0;
  const app = {
    ...demos,
    apply(ctx: DemosCtx) {
      const agent = ctx["svc.agent"];
      if (!agent) throw new Error("Missing service");
      demos.apply({
        ...ctx,
        clock: {
          ...ctx.clock,
          pause: async (ms = 0) => {
            if (ms < 200) return;
            delays.push(ms);
            await new Promise(() => {});
          },
        },
        "svc.agent": {
          ...agent,
          watch(method, input, next, end) {
            expect(method).toBe("get");
            const channel = { after: Number(input.after), job: input.job, next, end, closed: false };
            streams.push(channel);
            return () => {
              channel.closed = true;
            };
          },
        },
      });
    },
  };
  const device = start(app, {
    me: owner,
    city,
    roles: ["coordinator"],
    services: {
      async agent(call, input): Promise<ValueMap> {
        if (call === "state") return { key: "ok" };
        if (call === "start") return { job: String(++starts), bot: String(input.bot), owner, role: "general", state: "running" };
        if (call === "say") return say(String(input.job));
        if (call === "stop") return { job: String(input.job), state: "stopped" };
        if (call === "approve") return approve();
        if (call === "get") return get();
        if (call === "list") return list();
        return { jobs: [], bots: [], memories: [], routines: [] };
      },
    },
  });
  onTestFinished(() => device.dispose());
  await device.settle();
  delays.length = 0;
  const model = device.model<DemosModel>("demos");
  const stream = async (index: number) => {
    await vi.waitFor(() => expect(streams[index]).toBeDefined());
    const result = streams[index];
    if (!result) throw new Error("Missing subscription");
    return result;
  };
  return { device, stream, model, streams, delays, list, get, approve, say, active: () => model.sources.state.getSnapshot().active };
}

const frame: Snapshot = { job: "1", owner, bot: "pol", steps: 1, tokens: 10, state: "running", events: [] };
const user = { seq: 1, at: 1, kind: "user", data: '{"text":"Read this"}' };
const reply = { seq: 2, at: 2, kind: "assistant", data: '{"text":"Ready"}' };

test("a short reply is visible only after commit and stays single across a missed result and duplicate frames", async () => {
  const { model, active, stream } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "pol" });
  const first = await stream(0);
  const prompt = { ...user, data: '{"text":"Read this","replyMode":"messages"}' };
  const call = { seq: 2, at: 2, kind: "tool_call", data: '{"callId":"c","tool":"pol_message_user","input":{"message":"private"}}' };
  const result = {
    seq: 3,
    at: 3,
    kind: "tool_result",
    data: '{"callId":"c","tool":"pol_message_user","result":{"ok":true},"visibleMessage":"Checking"}',
  };
  const done = { seq: 4, at: 4, kind: "assistant", data: '{"text":"Ready","replyMode":"messages","verified":true}' };
  const visible = () => projectHomeTurns(active()).flatMap((turn) => (turn.kind === "assistant" ? [turn.text] : []));
  await first.next({ ...frame, events: [prompt, call], draftText: "Working", text: "Not verified" });
  expect(active()?.draftText).toBeUndefined();
  expect(active()?.text).toBeUndefined();
  expect(visible()).toEqual([]);
  await first.next({ ...frame, events: [done] });
  const resumed = await stream(1);
  expect(resumed.after).toBe(2);
  await first.next({ ...frame, events: [result] });
  expect(visible()).toEqual([]);
  await resumed.next({ ...frame, events: [result, result], draftText: "Not verified" });
  expect(visible()).toEqual(["Checking"]);
  await resumed.next({ ...frame, events: [done, result], state: "done", text: "Ready" });
  expect(visible()).toEqual(["Checking", "Ready"]);
  expect(active()?.text).toBe("Ready");
});

test("a gap keeps the accepted view and reopens from its cursor before showing a decision", async () => {
  const { device, model, active, stream, streams, delays } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "pol" });
  const first = await stream(0);
  await first.next({ ...frame, events: [user], draftText: "Reading" });
  const pending = { callId: "review", tool: "ask_owner", input: '{"prompt":"Proceed?"}' };
  const review = { seq: 3, at: 3, kind: "approval_req", data: JSON.stringify(pending) };
  await first.next({ ...frame, state: "waiting_approval", pending, events: [review] });
  expect(active()?.draftText).toBe("Reading");
  expect(active()?.pending).toBeUndefined();
  expect(first.closed).toBe(true);
  const resumed = await stream(1);
  expect(resumed.after).toBe(1);
  await first.next({ ...frame, state: "failed", error: "Older response", events: [reply] });
  await resumed.next({ ...frame, state: "waiting_approval", pending, events: [review, reply, reply, user] });
  expect(active()?.pending).toEqual(pending);
  expect(active()?.events.map((e) => e.seq)).toEqual([1, 2, 3]);
  expect(active()?.draftText).toBeUndefined();
  expect(resumed.closed).toBe(false);
  const decision = { seq: 4, at: 4, kind: "approval_res", data: JSON.stringify({ callId: "review", allow: true }) };
  await resumed.next({ ...frame, state: "queued", events: [decision] });
  expect(active()?.pending).toBeUndefined();
  expect(active()?.events.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
  await resumed.next({ ...frame, state: "done", text: "Done", events: [{ seq: 5, at: 5, kind: "done", data: "{}" }] });
  expect(active()?.state).toBe("done");
  expect(resumed.closed).toBe(true);
  expect(streams).toHaveLength(2);
  expect(delays).toEqual([]);
  expect(device.calls.filter((c) => c.call === "get")).toHaveLength(0);
});

test("a late approval receipt does not reopen an already completed stream", async () => {
  const { model, active, stream, streams, approve } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "pol" });
  const first = await stream(0);
  const pending = { callId: "review", tool: "ask_owner", input: '{"prompt":"Proceed?"}' };
  const review = { seq: 2, at: 2, kind: "approval_req", data: JSON.stringify(pending) };
  await first.next({ ...frame, state: "waiting_approval", pending, events: [user, review] });
  approve.mockImplementationOnce(async () => {
    const decision = { seq: 3, at: 3, kind: "approval_res", data: JSON.stringify({ callId: "review", allow: true }) };
    await first.next({ ...frame, state: "done", text: "Ready", events: [decision, { seq: 4, at: 4, kind: "done", data: "{}" }] });
    return { job: "1", state: "queued" };
  });
  const answer = await model.commands.answer.run({ job: "1", callId: "review", choice: "Yes", allow: true });
  expect(approve).toHaveBeenCalledOnce();
  expect(answer.ok).toBe(true);
  expect(active()?.state).toBe("done");
  expect(streams).toHaveLength(1);
});

test("only a newly queued turn reopens the stream when a send receipt arrives after completion", async () => {
  const { model, active, stream, streams, say } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "pol" });
  const first = await stream(0);
  await first.next({ ...frame, events: [user] });
  say.mockImplementationOnce(async (job) => {
    await first.next({
      ...frame,
      state: "done",
      text: "Ready",
      events: [
        { ...user, kind: "steer", seq: 2 },
        { ...reply, seq: 3 },
      ],
    });
    return { job, state: "running" };
  });
  expect((await model.commands.steer.run({ job: "1", text: "Read this" })).ok).toBe(true);
  expect(active()?.state).toBe("done");
  expect(streams).toHaveLength(1);
  say.mockResolvedValueOnce({ job: "1", state: "queued" });
  expect((await model.commands.steer.run({ job: "1", text: "Another turn" })).ok).toBe(true);
  expect((await stream(1)).after).toBe(3);
});

test("replayed events cannot roll a live draft back or end a newer turn", async () => {
  const { model, stream, active } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "pol" });
  const first = await stream(0);
  await first.next({ ...frame, events: [user, reply], draftText: "New draft" });
  const accepted = active();
  await first.next({ ...frame, events: [user], text: "Previously completed", state: "done" });
  expect(active()).toBe(accepted);
  expect(first.closed).toBe(false);
  await first.next({ ...frame, state: "done", text: "Ready", events: [{ seq: 3, at: 3, kind: "done", data: "{}" }] });
  expect(active()?.text).toBe("Ready");
  expect(first.closed).toBe(true);
});

test("read checkpoints from the active stream and drop withdrawn content on the next frame", async () => {
  const { model, stream, active, device } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "pol" });
  const first = await stream(0);
  const checkpoints = [{ seq: 1, label: "Review", createdAt: 1, bytes: 20 }];
  await first.next({
    ...frame,
    events: [user],
    checkpoints,
    text: "Prior answer",
    draftText: "Prior draft",
    plan: [{ title: "Draft", status: "done" }],
    deliverables: [{ id: "post", kind: "post_article", title: "Draft", body: "{}", summary: "Draft", createdAt: 1 }],
  });
  expect(active()?.deliverables).toHaveLength(1);
  expect(await model.commands.checkpoints.run({})).toMatchObject({ ok: true, data: { checkpoints } });
  expect(device.calls.filter((c) => c.call === "get" || c.call === "checkpoints")).toHaveLength(0);
  await first.next({ ...frame, events: [reply], state: "done" });
  expect(active()?.text).toBeUndefined();
  expect(active()?.draftText).toBeUndefined();
  expect(active()?.deliverables).toEqual([]);
  expect(active()?.plan).toEqual([]);
  expect(active()?.checkpoints).toEqual([]);
});

test("one job stream carries drafts, resumes from the accepted cursor and detaches on completion without reads", async () => {
  const { device, model, active, stream, streams, delays } = await setup();
  expect((await model.commands.dispatch.run({ ask: "Read this", bot: "pol" })).ok).toBe(true);
  const first = await stream(0);
  expect(first.after).toBe(0);
  await first.next({ ...frame, events: [user], draftText: "Re" });
  const events = active()?.events;
  await first.next({ ...frame, draftText: "Rea" });
  expect(device.kept.get("demos/tasks\u00001")).toBeUndefined();
  expect(active()?.events).toBe(events);
  expect(active()?.draftText).toBe("Rea");
  model.wake?.();
  expect(streams).toHaveLength(1);
  expect(delays).toHaveLength(0);
  first.end(failure("offline"));
  await vi.waitFor(() => expect(delays).toHaveLength(1));
  model.wake?.();
  const next = await stream(1);
  expect(first.closed).toBe(true);
  expect(next.after).toBe(1);
  await first.next({ ...frame, state: "failed", error: "Stale" });
  expect(active()?.state).toBe("running");
  await next.next({ ...frame, events: [user, reply], state: "done", text: "Ready" });
  next.end();
  await vi.waitFor(() => expect(next.closed).toBe(true));
  expect(active()?.events.map((e) => e.seq)).toEqual([1, 2]);
  expect(active()?.text).toBe("Ready");
  expect(device.calls.filter((c) => c.call === "get")).toHaveLength(0);
});

test.each(["wake", "refresh"])("a single response from an older host stays idle until %s resumes its cursor", async (action) => {
  const { model, stream, streams, delays, active } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "pol" });
  const first = await stream(0);
  await first.next({ ...frame, events: [user] });
  first.end();
  expect(first.closed).toBe(true);
  expect(delays).toHaveLength(0);
  expect(streams).toHaveLength(1);
  if (action === "wake") model.wake?.();
  else await model.commands.configure.run({ refresh: true });
  const resumed = await stream(1);
  expect(resumed.after).toBe(1);
  await resumed.next({ ...frame, state: "done", events: [reply], text: "Ready" });
  expect(active()?.text).toBe("Ready");
  expect(resumed.closed).toBe(true);
});

test.each(["get", "watch"])("a newer completion from %s wins when opening a running task", async (source) => {
  const { model, active, stream, get } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "pol" });
  const first = await stream(0);
  await first.next({ ...frame, events: [user], draftText: "Re" });
  const done = { ...frame, state: "done", text: "Ready" } as const;
  get.mockImplementationOnce(async () => {
    if (source === "watch") {
      await first.next({ ...done, events: [reply] });
      return { ...frame, events: [user], draftText: "Older" };
    }
    await first.next({ ...frame, draftText: "Rea" });
    return { ...done, events: [user, reply] };
  });
  await model.commands.open.run({ job: "1" });
  await vi.waitFor(() => expect(active()?.state).toBe("done"));
  expect(active()?.text).toBe("Ready");
  expect(active()?.events.map((event) => event.seq)).toEqual([1, 2]);
  expect(first.closed).toBe(true);
});

test("opening a waiting approval accepts a newer completion without restarting on duplicate or older snapshots", async () => {
  const { model, active, stream, streams, get } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "pol" });
  const first = await stream(0);
  const pending = { callId: "scope", tool: "ask_owner", input: '{"prompt":"Proceed?"}' };
  const review = { seq: 2, at: 2, kind: "approval_req", data: JSON.stringify(pending) };
  const waiting = { ...frame, state: "waiting_approval", pending, events: [user, review] };
  await first.next(waiting);
  const task = active();
  for (const snapshot of [waiting, { ...frame, state: "done", events: [user] }]) {
    get.mockResolvedValueOnce(snapshot);
    await model.commands.open.run({ job: "1" });
    expect(active()).toBe(task);
    expect(first.closed).toBe(false);
  }
  const decision = { seq: 3, at: 3, kind: "approval_res", data: JSON.stringify({ callId: "scope", allow: true }) };
  const done = { seq: 4, at: 4, kind: "done", data: "{}" };
  get.mockResolvedValueOnce({ ...frame, state: "done", text: "Ready", events: [user, review, decision, done] });
  await model.commands.open.run({ job: "1" });
  expect(active()).toMatchObject({ state: "done", text: "Ready" });
  expect(active()?.pending).toBeUndefined();
  expect(active()?.events.map((event) => event.seq)).toEqual([1, 2, 3, 4]);
  expect(first.closed).toBe(true);
  expect(streams).toHaveLength(1);
});

test("a one-shot read cannot move a live stream past a missing event", async () => {
  const { model, stream, active, get, streams } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "pol" });
  const first = await stream(0);
  await first.next({ ...frame, events: [user], draftText: "Reading" });
  get.mockResolvedValueOnce({ ...frame, events: [user, { ...reply, seq: 3 }], text: "Incomplete", state: "done" });
  await model.commands.open.run({ job: "1" });
  expect(active()?.draftText).toBe("Reading");
  expect(active()?.events).toHaveLength(1);
  expect(first.closed).toBe(false);
  await first.next({ ...frame, events: [reply], state: "done", text: "Ready" });
  expect(active()?.text).toBe("Ready");
  expect(streams).toHaveLength(1);
});

test("opening a live chat fetches just the missing entries and keeps its stream", async () => {
  const { device, model, active, stream, streams, get } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "pol" });
  const first = await stream(0);
  await first.next({ ...frame, events: [user] });
  const earlier = active()?.events[0];
  get.mockResolvedValueOnce({ ...frame, events: [reply] });
  await model.commands.open.run({ job: "1" });
  expect(device.calls.findLast((call) => call.call === "get")?.input.after).toBe(1);
  expect(active()?.events[0]).toBe(earlier);
  expect(active()?.events.map((event) => event.seq)).toEqual([1, 2]);
  expect(first.closed).toBe(false);
  await first.next({ ...frame, state: "done", text: "Ready", events: [reply, { seq: 3, at: 3, kind: "done", data: "{}" }] });
  expect(active()?.events.map((event) => event.seq)).toEqual([1, 2, 3]);
  expect(active()?.state).toBe("done");
  expect(streams).toHaveLength(1);
});

test("opening a routine still revalidates the complete record", async () => {
  const { device, model, stream, get } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "pol" });
  const first = await stream(0);
  const routine = { seq: 2, at: 2, kind: "routine", data: "{}" };
  await first.next({ ...frame, events: [user, routine] });
  get.mockResolvedValueOnce({ ...frame, events: [user, routine] });
  await model.commands.open.run({ job: "1" });
  expect(device.calls.findLast((call) => call.call === "get")?.input.after).toBe(0);
  expect(first.closed).toBe(false);
});

test.each(["steer", "done"])("a queued follow-up survives %s arriving on the previous stream", async (firstEvent) => {
  const { model, active, stream, streams, say } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "pol" });
  const first = await stream(0);
  await first.next({ ...frame, events: [user] });
  say.mockResolvedValueOnce({ job: "1", state: "queued" });
  expect((await model.commands.steer.run({ job: "1", text: "Read this" })).ok).toBe(true);
  expect(first.closed).toBe(false);
  expect(streams).toHaveLength(1);
  if (firstEvent === "done") {
    model.wake?.();
    await first.next({ ...frame, state: "done", text: "Ready", events: [reply] });
    expect(first.closed).toBe(true);
    expect(streams[1]?.after).toBe(2);
    const next = await stream(1);
    await next.next({ ...frame, events: [{ ...user, seq: 3 }] });
    await next.next({ ...frame, state: "done", text: "New reply", events: [{ ...reply, data: '{"text":"New reply"}', seq: 4 }] });
    expect(active()?.events.map((event) => event.seq)).toEqual([1, 2, 3, 4]);
    expect(active()?.text).toBe("New reply");
    expect(streams).toHaveLength(2);
  } else {
    await first.next({ ...frame, events: [{ ...user, seq: 2, kind: "steer" }] });
    await first.next({ ...frame, state: "done", text: "Ready", events: [{ ...reply, seq: 3 }] });
    expect(active()?.events.map((event) => event.seq)).toEqual([1, 2, 3]);
    expect(streams).toHaveLength(1);
  }
});

test("a delayed history response cannot restart a job completed by its stream", async () => {
  const { device, model, list, stream, streams, active } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "pol" });
  const first = await stream(0);
  await first.next({ ...frame, events: [user] });
  list.mockImplementationOnce(async () => {
    await first.next({ ...frame, events: [reply], state: "done", text: "Ready" });
    return {
      jobs: [{ job: "1", owner, bot: "pol", steps: 1, tokens: 10, state: "running", ask: "Read this", createdAt: 1, updatedAt: 2 }],
    };
  });
  model.wake?.();
  await device.settle();
  expect(active()?.state).toBe("done");
  expect(active()?.text).toBe("Ready");
  expect(streams).toHaveLength(1);
});

test("stopping a private job rejects late drafts and accepts the confirmed stop at its cursor", async () => {
  const { model, stream, active } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "pol" });
  const first = await stream(0);
  await first.next({ ...frame, events: [user], draftText: "Re" });
  expect((await model.commands.stop.run({ job: "1" })).ok).toBe(true);
  const final = await stream(1);
  expect(first.closed).toBe(true);
  expect(final.after).toBe(1);
  await first.next({ ...frame, draftText: "Late" });
  await final.next({ ...frame, draftText: "Earlier" });
  expect(active()?.state).toBe("stopped");
  expect(active()?.draftText).toBeUndefined();
  await final.next({ ...frame, state: "stopped", stopReason: "stopped by user", events: [{ seq: 2, kind: "stopped", at: 2, data: "{}" }] });
  expect(active()?.events.at(-1)?.kind).toBe("stopped");
  expect(final.closed).toBe(true);
});

test("a stream with the wrong owner is refused before gap recovery without saving a private reply", async () => {
  const { model, stream, active, delays, streams } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "pol" });
  const first = await stream(0);
  await first.next({ ...frame, owner: "did:zu:other", state: "done", text: "Private", events: [reply] });
  expect(first.closed).toBe(true);
  expect(streams).toHaveLength(1);
  expect(delays).toHaveLength(0);
  expect(active()?.text).toBeUndefined();
  expect(model.sources.state.getSnapshot().error).toBeTruthy();
});

test.each(["account change", "role revocation"])("%s discards in-flight snapshots and cancels the subscription", async (change) => {
  const { device, model, stream, active } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "pol" });
  const stale = await stream(0);
  if (change === "account change") device.as("did:zu:other", ["coordinator"]);
  else device.as(owner, []);
  await device.settle();
  expect(stale.closed).toBe(true);
  await stale.next({ ...frame, state: "done", text: "Private" });
  expect(active()).toBeUndefined();
});

test("group chat shares the push transport and cancels a stopped speaker before any late delegation", async () => {
  const { model, device, stream, streams } = await setup();
  const change = model.groupChat;
  if (!change) throw new Error("Missing group chat");
  const members = ["writer", "reader"];
  for (const name of members) await model.commands.saveBot.run({ id: name, name });
  const id = await change({ type: "save", title: "Authors", members });
  if (!id) throw new Error("No group");
  await change({ id, type: "send", text: "Read this" });
  const first = await stream(0);
  await first.next({ ...frame, bot: "writer", events: [user] });
  await first.next({ ...frame, bot: "writer", state: "done", text: "Stale\nNEXT: reader", events: [{ ...reply, seq: 3 }] });
  const resumed = await stream(1);
  expect(first.closed).toBe(true);
  expect(resumed.after).toBe(1);
  const delegation = {
    seq: 2,
    at: 1,
    kind: "delegation",
    data: JSON.stringify({
      peerAnswer: { index: 0, bot: "writer", name: "writer", result: "Review", status: "completed", next: "reader" },
    }),
  };
  await resumed.next({ ...frame, bot: "writer", events: [delegation] });
  expect(resumed.closed).toBe(false);
  expect(model.sources.state.getSnapshot().groups?.[0]?.speaker).toBe("reader");
  await change({ id, type: "stop" });
  expect(resumed.closed).toBe(true);
  await resumed.next({ ...frame, bot: "writer", state: "done", events: [{ ...delegation, seq: 3 }] });
  expect(model.sources.state.getSnapshot().groups?.[0]?.messages.map((m) => m.text)).toEqual(["Read this", "Review"]);
  expect(streams).toHaveLength(2);
  expect(device.calls.filter((c) => c.call === "get")).toHaveLength(0);
});

test("identical messages share one live stream and reconnect from the last confirmation", async () => {
  const { device, model, active, stream, streams } = await setup();
  const inMemoryEvents = () => model.sources.state.getSnapshot().libraryTasks.find((t) => t.job === "1")?.events;
  await model.commands.dispatch.run({ ask: "Read this", bot: "pol" });
  const first = await stream(0);
  expect(active()?.events).toEqual([]);
  expect(inMemoryEvents() ?? []).toEqual([]);
  expect(device.kept.get("demos/tasks\u00001")).toBeUndefined();
  await first.next({ ...frame, events: [user] });
  for (const seq of [2, 3]) {
    const previous = active()?.events;
    expect((await model.commands.steer.run({ job: "1", text: "Read this" })).ok).toBe(true);
    expect(streams).toHaveLength(1);
    expect(first.closed).toBe(false);
    expect(active()?.events).toEqual(previous);
    expect(inMemoryEvents()).toEqual(previous);
    const steer = { ...user, seq, kind: "steer" };
    await first.next({ ...frame, events: [steer, steer] });
    expect(active()?.events).toHaveLength(seq);
  }
  expect(active()?.events.map((e) => e.seq)).toEqual([1, 2, 3]);
  expect(inMemoryEvents()).toEqual(active()?.events);
  first.end(failure("offline"));
  model.wake?.();
  const resumed = await stream(1);
  expect(resumed.after).toBe(3);
  await resumed.next({ ...frame, state: "done", events: [{ ...reply, seq: 4 }] });
  expect(active()?.events.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
  expect(device.calls.filter((c) => c.call === "get")).toHaveLength(0);
});

test("a completed conversation receives a late delegated answer off screen and retries a failed read without switching chats", async () => {
  const { model, stream, list, get, device, active } = await setup();
  await model.commands.dispatch.run({ ask: "Read this", bot: "pol" });
  const first = await stream(0);
  await first.next({ ...frame, state: "done", text: "Ready", events: [user, reply] });
  expect(first.closed).toBe(true);
  await model.commands.dispatch.run({ ask: "Another question", bot: "pol", continueBot: false });
  await stream(1);
  expect(active()?.job).toBe("2");
  const answer = { seq: 3, at: 3, kind: "assistant", data: '{"text":"Review complete"}' };
  const job = { job: "1", owner, bot: "pol", steps: 2, tokens: 20, state: "done", ask: "Read this", createdAt: 1, updatedAt: 3 };
  list.mockResolvedValue({ jobs: [job, { ...job, job: "private", owner: "did:zu:someone" }] });
  get.mockRejectedValueOnce(failure("offline")).mockResolvedValue({
    ...frame,
    state: "done",
    steps: 2,
    tokens: 20,
    text: "Review complete",
    events: [user, reply, answer],
  });
  const saved = () => model.sources.state.getSnapshot().libraryTasks.find((t) => t.job === "1");
  model.wake?.();
  await device.settle();
  expect(get).toHaveBeenCalledOnce();
  expect(saved()?.text).toBe("Ready");
  model.wake?.();
  await device.settle();
  await vi.waitFor(() => expect(saved()?.text).toBe("Review complete"));
  model.wake?.();
  await device.settle();
  expect(get).toHaveBeenCalledTimes(2);
  expect(saved()?.events).toHaveLength(3);
  expect(active()?.job).toBe("2");
  expect(device.calls.filter((c) => c.call === "get").map((c) => c.input.job)).toEqual(["1", "1"]);
});

test.each(["done", "stopped"] as const)("a reloaded six-reply round waits for the host's %s outcome", async (state) => {
  const { model, device, stream } = await setup();
  const change = model.groupChat;
  if (!change) throw Error("Missing group chat");
  const members = ["writer", "reader"];
  for (const name of members) await model.commands.saveBot.run({ id: name, name });
  const id = await change({ type: "save", title: "Authors", members });
  if (!id) throw Error("Missing group");
  const room = () => model.sources.state.getSnapshot().groups?.[0];
  await change({ id, type: "send", text: "Discuss" });
  const first = await stream(0);
  const events = Array.from({ length: 6 }, (_, index) => {
    const bot = index % 2 ? "reader" : "writer";
    const next = bot === "writer" ? "reader" : "writer";
    return {
      seq: index + 1,
      at: index + 1,
      kind: "delegation",
      data: JSON.stringify({
        peerAnswer: { index, bot, name: bot, status: "completed", result: "Reply " + index, ...(index === 5 ? { limit: true } : { next }) },
      }),
    };
  });
  await first.next({ ...frame, bot: "writer", events });
  expect(room()).toMatchObject({ status: "working", job: "1", round: { after: 6, index: 6, limit: true } });
  device.as("did:zu:other", ["coordinator"]);
  await device.settle();
  expect(first.closed).toBe(true);
  expect(room()).toBeUndefined();
  device.as(owner, ["coordinator"]);
  await device.settle();
  const resumed = await stream(1);
  expect(resumed.job).toBe("1");
  expect(resumed.after).toBe(6);
  await resumed.next({ ...frame, bot: "writer", state, events: [{ kind: state, at: 7, seq: 7, data: "{}" }] });
  expect(room()?.status).toBe(state === "done" ? "limit" : "stopped");
  expect(room()?.messages).toHaveLength(7);
  expect(room()?.job).toBeUndefined();
  expect(room()?.round).toBeUndefined();
  expect(resumed.closed).toBe(true);
});
