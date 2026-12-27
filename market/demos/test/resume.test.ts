import type { AppServices } from "@pol/app-kit";
import { type FakeService, start } from "@pol/app-kit/testing";
import type { DemosThreadState } from "@pol/contract/svc/demos";
import { blobRef, type ValueMap } from "@pol/zu";
import { expect, test, vi } from "vitest";
import * as demosApp from "../src/index.ts";
import type { DemosModel, DemosTaskDetail } from "../src/model.ts";
import { recoveryFor, savedTimeoutDraft } from "../src/recovery.ts";
import type { WireMessageLike } from "../src/remote.ts";
import { seedContent } from "./legacy-bot.ts";
import { createPeerCommandBus, type PeerBusServices } from "./peer-bus.ts";
import { eventsToEntries, makeWireMessage } from "./test-entries.ts";

const CITY = "did:zu:city";
const ME = "did:zu:ari";
const JOB = "planning";
const NOW = Date.UTC(2026, 1, 5, 14);
const MIDNIGHT = Date.UTC(2026, 1, 6);
const DAILY = "Your daily assistant limit has been reached. Try again after midnight UTC.";

const userMsg = makeWireMessage({
  threadId: JOB,
  seq: 1,
  role: "user",
  at: NOW - 500,
  blocks: [
    { kind: "text", text: "Draft a brief" },
    { kind: "file", name: "notes.md", mime: "text/markdown", sizeBytes: 120 },
  ],
});
const progressMsg = makeWireMessage({
  threadId: JOB,
  seq: 2,
  role: "bot",
  at: NOW - 100,
  blocks: [{ kind: "text", text: "Drafting the brief." }],
});
const interruptedMsg = makeWireMessage({
  threadId: JOB,
  seq: 3,
  role: "bot",
  at: NOW,
  blocks: [{ kind: "error", summary: "Run interrupted" }],
});

function interrupted(
  opts: {
    readonly threadId?: string;
    readonly botId?: string;
    readonly ownerDid?: string;
    readonly state?: DemosThreadState;
    readonly error?: string;
    readonly errorKind?: string;
    readonly origin?: { readonly kind: "chat" | "routine" | "event"; readonly triggerJson?: string; readonly verified: boolean };
    readonly messages?: readonly WireMessageLike[];
    readonly deliverables?: readonly Record<string, unknown>[];
  } = {},
): ValueMap {
  const threadId = opts.threadId ?? JOB;
  const messages = opts.messages ?? [userMsg, progressMsg, interruptedMsg];
  const deliverables = opts.deliverables ?? [];
  return {
    thread: {
      threadId,
      botId: opts.botId ?? "demos",
      ownerDid: opts.ownerDid ?? ME,
      title: "Draft a brief",
      state: opts.state ?? "failed",
      tokens: 12,
      artifactCount: deliverables.length,
      ...(opts.origin ? { origin: opts.origin } : {}),
      ...(opts.error !== undefined ? { error: opts.error } : {}),
      ...(opts.errorKind !== undefined ? { errorKind: opts.errorKind } : {}),
      createdAt: NOW - 500,
      updatedAt: Number(messages.at(-1)?.createdAt ?? NOW),
    },
    messages,
    cursor: Number(messages.at(-1)?.eventSeq ?? 0),
    hasMoreBefore: false,
    queued: [],
    ...(deliverables.length > 0 ? { deliverables } : {}),
  } as unknown as ValueMap;
}

async function session(agent: FakeService, now = NOW, commandBus?: AppServices["commandBus"]) {
  const device = start(demosApp, {
    ...(commandBus ? { commandBus } : {}),
    me: ME,
    city: CITY,
    roles: ["coordinator"],
    now,
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-list") return { threads: [] };
        if (call === "bots-list") return { bots: [] };
        if (call === "routines-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        return agent(call, input);
      },
    },
  });
  device.seed(CITY, { type: "city/role", key: "coord", to: CITY, at: 1, body: { who: ME, kind: "coordinator", ok: true } });
  await seedContent(device);
  await device.settle();
  const model = device.model<DemosModel>("demos");
  const opened = await model.commands.open.run({ job: JOB });
  const serviceWrites = () => device.calls.filter(({ call }) => ["threads-send", "threads-answer", "devices-submit"].includes(call));
  return { device, state: () => model.sources.state.getSnapshot(), commands: model.commands, opened, serviceWrites };
}

test("a follow-up that prepares a pair tracks the returned job without rewriting the first turn", async () => {
  const question = "Please prepare both drafts from the event.";
  const { device, state, commands } = await session(async (call, input) => {
    if (call === "threads-send") return { threadId: "pair", state: "running" };
    if (call === "threads-get")
      return input.threadId === "pair"
        ? interrupted({
            threadId: "pair",
            state: "idle",
            messages: [
              makeWireMessage({ threadId: "pair", seq: 1, role: "user", at: NOW + 1, blocks: [{ kind: "text", text: question }] }),
              makeWireMessage({
                threadId: "pair",
                seq: 2,
                role: "bot",
                at: NOW + 2,
                blocks: [{ kind: "text", text: "Ready for review" }],
              }),
            ],
          })
        : interrupted({ state: "idle", messages: [userMsg] });
    return {};
  });
  try {
    const result = await commands.steer.run({ job: JOB, text: question });
    expect(result).toMatchObject({ ok: true, data: { job: "pair" } });
    await vi.waitFor(() => expect(state().tasks.some((t) => t.job === "pair" && t.state === "done")).toBe(true));
    expect(state().activeBot.id).toBe("demos");
    expect(state().tasks.filter((t) => t.job === JOB)).toHaveLength(1);
  } finally {
    device.dispose();
  }
});

test("a follow-up quotes only the selected article after rechecking its availability and author", async () => {
  const draft = (id: string, text: string) => ({
    id,
    kind: "post_article",
    title: id,
    summary: "",
    createdAt: NOW,
    body: JSON.stringify({ title: id, blocks: [{ kind: "paragraph", text }] }),
  });
  const ref = { job: "older", deliverableId: "edited" };
  const input = { job: JOB, text: "Shorter, please.", draftRef: ref };
  let changes: Parameters<typeof interrupted>[0] = {};
  const { device, commands, serviceWrites } = await session(async (call, args) => {
    if (call === "threads-send") return { threadId: JOB, state: "idle" };
    if (call === "threads-get") {
      const threadId = String(args.threadId);
      return interrupted({
        threadId,
        state: "idle",
        messages: [makeWireMessage({ threadId, seq: 1, role: "user", at: NOW - 500, blocks: [{ kind: "text", text: "Draft it" }] })],
        ...(threadId === ref.job
          ? { deliverables: [draft("edited", "Use this earlier draft."), draft("source", "Original transcript.")], ...changes }
          : { deliverables: [draft("latest", "A different story.")] }),
      });
    }
    return {};
  });
  try {
    await commands.open.run({ job: ref.job });
    await commands.open.run({ job: JOB });
    for (changes of [
      { botId: "other" },
      { ownerDid: "another" },
      { origin: { kind: "routine" as const, verified: false } },
      { deliverables: [] },
      { state: "running" as const },
    ]) {
      expect((await commands.steer.run(input)).ok).toBe(false);
    }
    expect(serviceWrites()).toHaveLength(0);
    changes = {};
    expect((await commands.steer.run(input)).ok).toBe(true);
    expect(serviceWrites()).toHaveLength(1);
    expect(serviceWrites()[0]?.input).toMatchObject({
      threadId: JOB,
      text: "Shorter, please.",
      inlineAttachments: [{ name: "Selected-draft.md", mime: "text/plain", text: "# edited\n\nUse this earlier draft." }],
    });
  } finally {
    device.dispose();
  }
});

test("resume addresses one interrupted turn and leaves later Bot selection alone", async () => {
  let finish: () => void = () => {};
  const response = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let sent = false;
  const { device, commands, state, opened, serviceWrites } = await session(async (call, input) => {
    if (call === "threads-get") {
      if (!sent) return interrupted();
      const afterSeq = Number(input.afterSeq ?? 0);
      const all = [
        userMsg,
        progressMsg,
        interruptedMsg,
        makeWireMessage({ threadId: JOB, seq: 4, role: "user", at: NOW + 1, blocks: [{ kind: "text", text: "/resume 3" }] }),
        makeWireMessage({ threadId: JOB, seq: 5, role: "bot", at: NOW + 2, blocks: [{ kind: "text", text: "Finished" }] }),
      ];
      return interrupted({
        state: "idle",
        messages: all.filter((m) => Number(m.seq) > afterSeq),
      });
    }
    if (call === "threads-send") {
      await response;
      sent = true;
      return { threadId: JOB, state: "running" };
    }
    return {};
  });
  try {
    expect(opened).toMatchObject({ ok: true, data: { resumeSeq: 3 } });
    const request = { job: JOB, seq: 3 };
    const sending = commands.resume.run(request);
    await vi.waitFor(() => expect(serviceWrites()).toHaveLength(1));
    expect(serviceWrites()[0]?.input).toEqual({
      requestId: expect.any(String),
      threadId: JOB,
      owner: ME,
      bot: "demos",
      text: "/resume 3",
      soul: "",
    });
    expect((await commands.resume.run(request)).ok).toBe(false);
    await commands.configure.run({ bot: "content" });
    finish();
    expect(await sending).toMatchObject({ ok: true, data: { job: JOB } });
    await vi.waitFor(() => expect(state().tasks.some((t) => t.job === JOB && t.state === "done")).toBe(true));
    expect(state().activeBot.id).toBe("content");
    expect((await commands.resume.run(request)).ok).toBe(false);
    expect(serviceWrites()).toHaveLength(1);
  } finally {
    finish();
    device.dispose();
  }
});

test("resume refreshes a stale approval and never sends a steering or approval message", async () => {
  let changed = false;
  const { device, commands, state, serviceWrites } = await session(async (call) => {
    if (call !== "threads-get") return {};
    if (!changed) return interrupted();
    return interrupted({
      state: "waiting_input",
      messages: [
        userMsg,
        progressMsg,
        interruptedMsg,
        makeWireMessage({
          threadId: JOB,
          seq: 4,
          role: "bot",
          at: NOW + 10,
          blocks: [
            {
              kind: "device_work",
              workId: "pending",
              connector: "device",
              action: "publish_city_notice",
              summary: "Publish notice",
              payloadJson: "{}",
              status: "pending",
            },
          ],
        }),
      ],
    });
  });
  try {
    changed = true;
    expect((await commands.resume.run({ job: JOB, seq: 3 })).ok).toBe(false);
    expect(state().active?.pending?.callId).toBe("pending");
    expect(serviceWrites()).toHaveLength(0);
  } finally {
    device.dispose();
  }
});

test("one missing receipt, an offline server or a later interruption cannot restart previous work", async () => {
  for (const latest of ["offline", "newer", "foreign"] as const) {
    let changed = false;
    const { device, commands, state, serviceWrites } = await session(async (call) => {
      if (call !== "threads-get") return {};
      if (!changed) return interrupted();
      if (latest === "offline") throw new Error("offline");
      if (latest === "foreign") return interrupted({ ownerDid: "did:zu:other" });
      return interrupted({
        messages: [
          userMsg,
          progressMsg,
          interruptedMsg,
          makeWireMessage({ threadId: JOB, seq: 4, role: "user", at: NOW + 1, blocks: [{ kind: "text", text: "Draft a brief" }] }),
          makeWireMessage({ threadId: JOB, seq: 5, role: "bot", at: NOW + 2, blocks: [{ kind: "error", summary: "Interrupted again" }] }),
        ],
      });
    });
    try {
      changed = true;
      expect((await commands.resume.run({ job: JOB, seq: 3 })).ok).toBe(false);
      expect(state().active?.owner).toBe(ME);
      expect(serviceWrites()).toHaveLength(0);
    } finally {
      device.dispose();
    }
  }
});

test.each(["same", "newer", "approval", "different evidence", "switched back"] as const)(
  "resume rechecks a racing history refresh (%s)",
  async (change) => {
    const messages: WireMessageLike[] = [
      userMsg,
      ...Array.from({ length: 137 }, (_, i) =>
        makeWireMessage({
          threadId: JOB,
          seq: i + 2,
          role: "bot",
          at: NOW,
          blocks: [{ kind: "tool", callId: `c_${i + 2}`, tool: "read_file", status: "done" }],
        }),
      ),
      makeWireMessage({
        threadId: JOB,
        seq: 139,
        role: "bot",
        at: NOW,
        blocks: [{ kind: "error", summary: "Run interrupted" }],
      }),
    ];
    const origin = { kind: "routine" as const, triggerJson: "{}", verified: false };
    const full = interrupted({ origin, messages });
    let finishRefresh = () => {};
    let finishCheck = () => {};
    const refresh = new Promise<void>((resolve) => {
      finishRefresh = resolve;
    });
    const check = new Promise<void>((resolve) => {
      finishCheck = resolve;
    });
    let reads = 0;
    const { device, commands, opened, serviceWrites } = await session(async (call) => {
      if (call === "threads-send") return { threadId: JOB, state: "running" };
      if (call !== "threads-get") return {};
      reads++;
      if (reads === 1) return interrupted({ origin, messages: [userMsg, ...messages.slice(-119)] });
      if (reads === 3) {
        await check;
        return full;
      }
      await refresh;
      if (change === "newer") {
        return interrupted({
          origin,
          messages: [
            ...messages,
            makeWireMessage({ threadId: JOB, seq: 140, role: "user", at: NOW + 1, blocks: [{ kind: "text", text: "Next" }] }),
            makeWireMessage({ threadId: JOB, seq: 141, role: "bot", at: NOW + 2, blocks: [{ kind: "error", summary: "Stopped again" }] }),
          ],
        });
      }
      if (change === "approval") return interrupted({ origin, state: "waiting_input", messages });
      if (change === "different evidence") {
        return interrupted({
          origin,
          messages: [
            makeWireMessage({ threadId: JOB, seq: 1, role: "user", at: NOW - 500, blocks: [{ kind: "text", text: "Different request" }] }),
            ...messages.slice(1),
          ],
        });
      }
      return full;
    });
    try {
      expect(opened).toMatchObject({ ok: true, data: { resumeSeq: 139 } });
      expect(await commands.open.run({ job: JOB })).toMatchObject({ ok: true, data: { resumeSeq: 139 } });
      const sending = commands.resume.run({ job: JOB, seq: 139 });
      await vi.waitFor(() => expect(reads).toBe(3));
      finishRefresh();
      await device.settle();
      if (change === "same") expect((await commands.resume.run({ job: JOB, seq: 139 })).ok).toBe(false);
      if (change === "switched back") {
        device.as("did:zu:other", ["coordinator"]);
        await device.settle();
        device.as(ME, ["coordinator"]);
        await device.settle();
        expect(await commands.open.run({ job: JOB })).toMatchObject({ ok: true, data: { resumeSeq: 139 } });
      }
      device.tick(100);
      finishCheck();
      expect((await sending).ok).toBe(change === "same");
      expect(serviceWrites().map(({ input }) => input)).toEqual(
        change === "same" ? [{ requestId: expect.any(String), threadId: JOB, owner: ME, bot: "demos", text: "/resume 139", soul: "" }] : [],
      );
    } finally {
      finishRefresh();
      finishCheck();
      device.dispose();
    }
  },
);

test("a saved checkpoint does not replace the turn to resume", async () => {
  const checkpointedDetail: DemosTaskDetail = {
    job: JOB,
    bot: "demos",
    owner: ME,
    scope: "self",
    role: "general",
    state: "stopped",
    ask: "Draft a brief",
    steps: 2,
    tokens: 12,
    plan: [],
    checkpoints: [{ seq: 1, label: "Draft saved", createdAt: NOW + 1, bytes: 100 }],
    deliverables: [],
    events: [],
    entries: eventsToEntries([
      { seq: 1, at: NOW - 500, kind: "user", data: JSON.stringify({ text: "Draft a brief" }) },
      { seq: 2, at: NOW - 100, kind: "assistant", data: JSON.stringify({ text: "Drafting the brief." }) },
      { seq: 3, at: NOW, kind: "stopped", data: JSON.stringify({ reason: "stopped by user" }) },
      { seq: 4, at: NOW + 1, kind: "checkpoint", data: '{"label":"Draft saved"}' },
    ]),
    createdAt: NOW - 500,
    updatedAt: NOW + 1,
  };
  expect(recoveryFor(checkpointedDetail)).toEqual({ kind: "resume", seq: 3 });

  const { device, commands, opened, serviceWrites } = await session(async (call) => {
    if (call === "threads-get") return interrupted();
    if (call === "threads-send") return { threadId: JOB, state: "running" };
    return {};
  });
  try {
    expect(opened).toMatchObject({ ok: true, data: { resumeSeq: 3 } });
    expect((await commands.resume.run({ job: JOB, seq: 3 })).ok).toBe(true);
    expect(serviceWrites().map(({ input }) => input)).toEqual([
      { requestId: expect.any(String), threadId: JOB, owner: ME, bot: "demos", text: "/resume 3", soul: "" },
    ]);
  } finally {
    device.dispose();
  }
});

test("a lost resume acknowledgement refreshes the same Bot without another write", async () => {
  let sent = false;
  const { device, commands, state, serviceWrites } = await session(async (call) => {
    if (call === "threads-get")
      return sent
        ? interrupted({
            state: "idle",
            messages: [
              userMsg,
              progressMsg,
              interruptedMsg,
              makeWireMessage({ threadId: JOB, seq: 4, role: "user", at: NOW + 1, blocks: [{ kind: "text", text: "/resume 3" }] }),
              makeWireMessage({ threadId: JOB, seq: 5, role: "bot", at: NOW + 2, blocks: [{ kind: "text", text: "Finished" }] }),
            ],
          })
        : interrupted();
    if (call === "threads-send") {
      sent = true;
      throw new Error("private /resume 3 diagnostics");
    }
    return {};
  });
  try {
    const outcome = await commands.resume.run({ job: JOB, seq: 3 });
    expect(outcome).toMatchObject({ ok: true, data: { job: JOB, state: "done" } });
    await vi.waitFor(() => expect(state().active?.state).toBe("done"));
    expect(serviceWrites()).toHaveLength(1);
  } finally {
    device.dispose();
  }
});

test("a refused resume keeps the task, never exposes technical details and never resends", async () => {
  for (const reason of ["This task has changed. Open it again.", "This task can’t be resumed.", "private /resume 3 diagnostics"]) {
    const { device, commands, state, serviceWrites } = await session(async (call) => {
      if (call === "threads-get") return interrupted();
      if (call === "threads-send") throw new Error(reason);
      return {};
    });
    try {
      expect(await commands.resume.run({ job: JOB, seq: 3 })).toMatchObject({
        ok: false,
        error: {
          messageKey: reason.startsWith("This task") ? reason : "Couldn’t resume. Check the task and try again.",
        },
      });
      expect(state().active?.state).toBe("failed");
      expect(serviceWrites()).toHaveLength(1);
    } finally {
      device.dispose();
    }
  }
});

test("daily access unlocks only at the next UTC midnight after the interruption, even after reopening", async () => {
  const dailyMsg = makeWireMessage({
    threadId: JOB,
    seq: 3,
    role: "bot",
    at: NOW,
    blocks: [{ kind: "error", summary: DAILY, errorKind: "daily" }],
  });
  for (const now of [MIDNIGHT - 1, MIDNIGHT]) {
    const { device, commands, opened, serviceWrites } = await session(async (call) => {
      if (call === "threads-get") return interrupted({ error: DAILY, errorKind: "daily", messages: [userMsg, progressMsg, dailyMsg] });
      if (call === "threads-send") return { threadId: JOB, state: "running" };
      return {};
    }, now);
    try {
      expect(opened).toMatchObject({ ok: true, data: { resumeSeq: 3, resumeAfter: MIDNIGHT } });
      expect(serviceWrites()).toHaveLength(0);
      expect((await commands.resume.run({ job: JOB, seq: 3 })).ok).toBe(now >= MIDNIGHT);
      expect(serviceWrites()).toHaveLength(now >= MIDNIGHT ? 1 : 0);
    } finally {
      device.dispose();
    }
  }
});

test("resume excludes skipped questions, pending or completed writes, blocked configurations and older partial caches", async () => {
  const restoredTask: DemosTaskDetail = {
    job: JOB,
    bot: "demos",
    owner: ME,
    scope: "self",
    role: "general",
    state: "stopped",
    ask: "Draft a brief",
    steps: 2,
    tokens: 12,
    plan: [],
    checkpoints: [],
    deliverables: [],
    events: [],
    entries: eventsToEntries([
      { seq: 1, at: NOW - 500, kind: "user", data: '{"text":"Draft a brief"}' },
      { seq: 2, at: NOW - 100, kind: "assistant", data: '{"text":"Drafting"}' },
      { seq: 3, at: NOW, kind: "stopped", data: '{"reason":"stopped by user"}' },
      { seq: 4, at: NOW + 1, kind: "checkpoint", data: '{"restoredSeq":2}' },
    ]),
    createdAt: NOW - 500,
    updatedAt: NOW + 1,
  };
  expect(recoveryFor(restoredTask)).toEqual({ kind: "manual" });

  for (const item of [
    interrupted({
      messages: [
        userMsg,
        makeWireMessage({
          threadId: JOB,
          seq: 2,
          role: "bot",
          at: NOW - 100,
          blocks: [{ kind: "question", questionId: "q1", prompt: "Choose", options: ["A"], status: "expired" }],
        }),
        interruptedMsg,
      ],
    }),
    interrupted({
      messages: [
        userMsg,
        makeWireMessage({
          threadId: JOB,
          seq: 2,
          role: "bot",
          at: NOW - 100,
          blocks: [
            {
              kind: "device_work",
              workId: "w1",
              connector: "device",
              action: "publish_city_notice",
              summary: "Publish",
              payloadJson: "{}",
              status: "pending",
            },
          ],
        }),
        interruptedMsg,
      ],
    }),
    interrupted({
      messages: [
        userMsg,
        makeWireMessage({
          threadId: JOB,
          seq: 2,
          role: "bot",
          at: NOW - 100,
          blocks: [
            {
              kind: "device_work",
              workId: "w2",
              connector: "device",
              action: "publish_city_archive",
              summary: "Archive",
              payloadJson: "{}",
              status: "submitted",
            },
          ],
        }),
        interruptedMsg,
      ],
    }),
    interrupted({
      error: "Your daily assistant access is paused. Contact a coordinator.",
      errorKind: "daily",
      messages: [
        userMsg,
        progressMsg,
        makeWireMessage({
          threadId: JOB,
          seq: 3,
          role: "bot",
          at: NOW,
          blocks: [{ kind: "error", summary: "Your daily assistant access is paused. Contact a coordinator.", errorKind: "daily" }],
        }),
      ],
    }),
    interrupted({ messages: [userMsg, progressMsg] }),
    interrupted({ messages: [interruptedMsg] }),
    interrupted({
      messages: [
        userMsg,
        makeWireMessage({
          threadId: JOB,
          seq: 2,
          role: "bot",
          at: NOW - 100,
          blocks: [
            {
              kind: "device_work",
              workId: "publish",
              connector: "device",
              action: "publish_city_notice",
              summary: "Publish",
              payloadJson: "{}",
              status: "pending",
            },
          ],
        }),
        makeWireMessage({
          threadId: JOB,
          seq: 3,
          role: "bot",
          at: NOW - 50,
          blocks: [{ kind: "question", questionId: "question", prompt: "Ok?", status: "answered", answer: "Yes" }],
        }),
        makeWireMessage({ threadId: JOB, seq: 4, role: "bot", at: NOW, blocks: [{ kind: "error", summary: "Run interrupted" }] }),
      ],
    }),
  ]) {
    const { device, commands, opened, serviceWrites } = await session(async (call) => (call === "threads-get" ? item : {}));
    try {
      expect(opened.ok && opened.data.resumeSeq).toBeUndefined();
      expect((await commands.resume.run({ job: JOB, seq: 3 })).ok).toBe(false);
      expect(serviceWrites()).toHaveLength(0);
    } finally {
      device.dispose();
    }
  }
});

test("resume binds late, checkpointed delivery after a timeout to the last observed event", () => {
  const archive = {
    id: "draft",
    kind: "archive_batch" as const,
    title: "Talk",
    summary: "",
    body: JSON.stringify({ markdown: "Transcript" }),
    createdAt: NOW,
    blobs: [],
  };
  const checkpoint = { seq: 2, label: "Draft", createdAt: NOW + 4, bytes: 200 };
  const detail: DemosTaskDetail = {
    job: JOB,
    bot: "demos",
    owner: ME,
    scope: "self",
    role: "general",
    state: "stopped",
    ask: "Draft a brief",
    steps: 2,
    tokens: 12,
    stopReason: "This turn reached its time limit. Send a new message with a smaller step.",
    plan: [],
    checkpoints: [checkpoint],
    deliverables: [archive],
    events: [],
    entries: eventsToEntries([
      { seq: 1, at: NOW - 500, kind: "user", data: JSON.stringify({ text: "Draft a brief", attachments: ["notes.md"] }) },
      { seq: 2, at: NOW - 100, kind: "assistant", data: JSON.stringify({ text: "Drafting the brief." }) },
      { seq: 3, at: NOW, kind: "stopped", data: '{"reason":"wall time limit reached"}' },
      { seq: 4, at: NOW + 1, kind: "plan", data: "{}" },
      { seq: 5, at: NOW + 2, kind: "deliverable", data: JSON.stringify(archive) },
      { seq: 6, at: NOW + 4, kind: "checkpoint", data: JSON.stringify(checkpoint) },
      { seq: 7, at: NOW + 5, kind: "plan", data: "{}" },
    ]),
    createdAt: NOW - 500,
    updatedAt: NOW + 5,
  };
  expect(savedTimeoutDraft(detail, true)?.id).toBe("draft");
  expect(recoveryFor(detail)).toEqual({ kind: "resume", seq: 7 });
});

test("a reopened stopped conversation reads only the deck belonging to its own draft", async () => {
  const deck = { cid: "deck", path: "slides.pdf", mime: "application/pdf", size: 3 };
  const draft = {
    id: "draft",
    kind: "archive_batch",
    title: "Talk",
    summary: "",
    body: JSON.stringify({ markdown: "![First](slide:1)" }),
    createdAt: NOW,
    blobs: [deck, { ...deck, cid: "text", mime: "text/markdown" }],
  };
  const { device, serviceWrites } = await session(async (call) =>
    call === "threads-get" ? interrupted({ state: "stopped", deliverables: [draft] }) : {},
  );
  try {
    const model = device.model<DemosModel>("demos");
    const read = vi.spyOn(device.ctx.files, "read").mockResolvedValue(new Uint8Array([1, 2, 3]));
    expect(await model.readDeck?.(JOB, "draft", "deck")).toEqual(new Uint8Array([1, 2, 3]));
    expect(await model.readDeck?.("other", "draft", "deck")).toBeUndefined();
    expect(await model.readDeck?.(JOB, "other", "deck")).toBeUndefined();
    expect(await model.readDeck?.(JOB, "draft", "text")).toBeUndefined();
    expect(read).toHaveBeenCalledExactlyOnceWith("deck");
    expect(serviceWrites()).toHaveLength(0);
  } finally {
    device.dispose();
  }
});

test("Save Draft in the original conversation renders its bound deck and requests only local Post storage", async () => {
  const draft = {
    id: "draft",
    kind: "archive_batch",
    title: "Talk",
    summary: "",
    body: JSON.stringify({ markdown: "# Talk\n\nOpening\n\n## First @1:10 #2\n\n[1:11] Details\n\n![Example](slide:2)" }),
    createdAt: NOW,
    blobs: [{ cid: "deck", path: "slides.pdf", mime: "application/pdf", size: 3 }],
  };
  const jpeg = new Uint8Array([255, 216, 255, 217]);
  const calls: string[] = [];
  let peer: PeerBusServices | undefined;
  const { device, commands, serviceWrites } = await session(
    async (call) => (call === "threads-get" ? interrupted({ state: "stopped", deliverables: [draft] }) : {}),
    NOW,
    createPeerCommandBus(() => peer!, {
      fallback: {
        async invoke(app, cmd, args) {
          calls.push(`${app}.${cmd}`);
          expect(args).toEqual({ bytes: jpeg, width: 1600, height: 900, mime: "image/jpeg" });
          return { ok: true, data: { cid: blobRef(jpeg, "image/jpeg").ref.toString(), mime: "image/jpeg", size: jpeg.length } };
        },
      },
    }),
  );
  peer = device.ctx;
  try {
    const model = device.model<DemosModel>("demos");
    const input = { job: JOB, deliverableId: "draft", target: "post_draft" as const };
    expect((await commands.adopt.run(input)).ok).toBe(false);
    const read = vi.spyOn(device.ctx.files, "read").mockResolvedValue(new Uint8Array([1, 2, 3]));
    const close = vi.fn();
    const off = model.registerSlideRenderer?.(async (bytes) => {
      expect(bytes).toEqual(new Uint8Array([1, 2, 3]));
      return {
        count: 2,
        close,
        async renderSlideJpeg(page) {
          expect(page).toBe(2);
          return { bytes: jpeg, width: 1600, height: 900 };
        },
      };
    });
    const saved = await commands.adopt.run(input);
    expect(saved).toMatchObject({ ok: true, data: { adopted: true } });
    off?.();
    expect(read).toHaveBeenCalledExactlyOnceWith("deck");
    expect(calls).toEqual(["post.uploadMedia"]);
    expect(close).toHaveBeenCalledOnce();
    expect(serviceWrites()).toHaveLength(0);
  } finally {
    device.dispose();
  }
});
