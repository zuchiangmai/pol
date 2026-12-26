import type { AppServices } from "@pol/app-kit";
import { type FakeService, start } from "@pol/app-kit/testing";
import { blobRef, type ValueMap } from "@pol/zu";
import { expect, test, vi } from "vitest";
import * as demosApp from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";
import { seedContent } from "./legacy-bot.ts";
import { createPeerCommandBus, type PeerBusServices } from "./peer-bus.ts";
import { adaptAgentView } from "./test-entries.ts";

const CITY = "did:zu:city";
const ME = "did:zu:ari";
const JOB = "planning";
const botGrants = { bot: "demos", plugins: expect.arrayContaining(["archive"]), uses: expect.arrayContaining(["records"]) };
const NOW = Date.UTC(2026, 1, 5, 14);
const MIDNIGHT = Date.UTC(2026, 1, 6);
const DAILY = "Your daily assistant limit has been reached. Try again after midnight UTC.";
const stopped = { seq: 3, at: NOW, kind: "stopped", data: JSON.stringify({ reason: "stopped by user" }) };
const user = { seq: 1, at: NOW - 500, kind: "user", data: JSON.stringify({ text: "Draft a brief", attachments: ["notes.md"] }) };
const progress = { seq: 2, at: NOW - 100, kind: "assistant", data: JSON.stringify({ text: "Drafting the brief." }) };

function interrupted(changes: ValueMap = {}): ValueMap {
  return {
    job: JOB,
    bot: "demos",
    owner: ME,
    role: "general",
    steps: 2,
    tokens: 12,
    state: "stopped",
    events: [user, progress, stopped],
    ...changes,
  };
}

async function session(agent: FakeService, now = NOW, commandBus?: AppServices["commandBus"]) {
  const device = start(demosApp, {
    ...(commandBus ? { commandBus } : {}),
    me: ME,
    city: CITY,
    roles: ["coordinator"],
    now,
    services: {
      demos: adaptAgentView(async (call, input) => {
        if (call === "state") return { key: "ok" };
        if (call === "list") return { jobs: [] };
        if (call === "bots-status") return { bots: [] };
        if (call === "pass-list") return { passes: [] };
        return agent(call, input);
      }),
    },
  });
  device.seed(CITY, { type: "city/role", key: "coord", to: CITY, at: 1, body: { who: ME, kind: "coordinator", ok: true } });
  await seedContent(device);
  await device.settle();
  const model = device.model<DemosModel>("demos");
  const opened = await model.commands.open.run({ job: JOB });
  const serviceWrites = () => device.calls.filter(({ call }) => ["say", "start", "approve", "restore"].includes(call));
  return { device, state: () => model.sources.state.getSnapshot(), commands: model.commands, opened, serviceWrites };
}

test("a follow-up that prepares a pair tracks the returned job without rewriting the first turn", async () => {
  const question = "Please prepare both drafts from the event.";
  const { device, state, commands } = await session(async (call, input) => {
    if (call === "say") return { job: "pair", state: "queued" };
    if (call === "get")
      return input.job === "pair"
        ? interrupted({
            job: "pair",
            state: "done",
            text: "Ready for review",
            events: [
              { seq: 1, at: NOW + 1, kind: "user", data: JSON.stringify({ text: question }) },
              { seq: 2, at: NOW + 2, kind: "done", data: JSON.stringify({ text: "Ready for review", verified: true }) },
            ],
          })
        : interrupted({ state: "done", events: [user] });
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
  let changes: ValueMap = {};
  const { device, commands, serviceWrites } = await session(async (call, args) => {
    if (call === "say") return { job: JOB, state: "done" };
    if (call === "get")
      return interrupted({
        job: String(args.job),
        state: "done",
        events: [{ ...user, data: JSON.stringify({ text: "Draft it", inChat: true }) }],
        ...(args.job === ref.job
          ? { deliverables: [draft("edited", "Use this earlier draft."), draft("source", "Original transcript.")], ...changes }
          : { deliverables: [draft("latest", "A different story.")] }),
      });
    return {};
  });
  try {
    await commands.open.run({ job: ref.job });
    await commands.open.run({ job: JOB });
    for (changes of [{ bot: "other" }, { owner: "another" }, { events: [user] }, { deliverables: [] }, { state: "running" }]) {
      expect((await commands.steer.run(input)).ok).toBe(false);
    }
    expect(serviceWrites()).toHaveLength(0);
    changes = {};
    expect((await commands.steer.run(input)).ok).toBe(true);
    expect(serviceWrites()).toHaveLength(1);
    expect(serviceWrites()[0]?.input).toMatchObject({
      job: JOB,
      text: "Shorter, please.",
      attachments: [{ text: "# edited\n\nUse this earlier draft." }],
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
    if (call === "get") {
      if (!sent) return interrupted();
      return interrupted({
        state: "done",
        text: "Finished",
        events: [
          user,
          progress,
          stopped,
          { seq: 4, at: NOW + 1, kind: "user", data: JSON.stringify({ text: "Resume", resumeSeq: 3 }) },
          { seq: 5, at: NOW + 2, kind: "done", data: JSON.stringify({ text: "Finished", verified: true }) },
        ].filter((e) => e.seq > Number(input.after)),
      });
    }
    if (call === "say") {
      await response;
      sent = true;
      return { job: JOB, state: "queued" };
    }
    return {};
  });
  try {
    expect(opened).toMatchObject({ ok: true, data: { resumeSeq: 3 } });
    const request = { job: JOB, seq: 3 };
    const sending = commands.resume.run(request);
    await vi.waitFor(() => expect(serviceWrites()).toHaveLength(1));
    expect(serviceWrites()[0]?.input).toEqual({ requestId: expect.any(String), job: JOB, text: "/resume 3", soul: "", botGrants });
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
    if (call !== "get") return {};
    if (!changed) return interrupted();
    return interrupted({
      state: "waiting_approval",
      pending: { tool: "publish_city_notice", callId: "pending", input: "{}" },
      events: [user, progress, stopped, { seq: 4, kind: "approval_req", at: NOW + 10, data: "{}" }],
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
  for (const latest of ["offline", "newer", "foreign"]) {
    let changed = false;
    const { device, commands, state, serviceWrites } = await session(async (call) => {
      if (call !== "get") return {};
      if (!changed) return interrupted();
      if (latest === "offline") throw new Error("offline");
      if (latest === "foreign") return interrupted({ owner: "did:zu:other" });
      return interrupted({ events: [user, progress, stopped, { ...user, seq: 4 }, { ...stopped, seq: 5 }] });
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

test.each(["same", "newer", "approval", "different evidence", "switched back"])(
  "resume rechecks a racing history refresh (%s)",
  async (change) => {
    const events = [
      user,
      { seq: 2, at: NOW, kind: "routine", data: "{}" },
      ...Array.from({ length: 136 }, (_, i) => ({ seq: i + 3, at: NOW, kind: "tool_result", data: "{}" })),
      { ...stopped, seq: 139 },
    ];
    const full = interrupted({ role: "editor", events });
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
      if (call === "say") return { job: JOB, state: "queued" };
      if (call !== "get") return {};
      reads++;
      if (reads === 1) return { ...full, events: [user, ...events.slice(-119)] };
      if (reads === 3) {
        await check;
        return full;
      }
      await refresh;
      if (change === "newer") return { ...full, events: [...events, { ...user, seq: 140 }, { ...stopped, seq: 141 }] };
      if (change === "approval") return { ...full, state: "waiting_approval" };
      if (change === "different evidence")
        return { ...full, events: [{ ...user, data: '{"text":"Different request"}' }, ...events.slice(1)] };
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
        change === "same" ? [{ requestId: expect.any(String), job: JOB, text: "/resume 139", soul: "" }] : [],
      );
    } finally {
      finishRefresh();
      finishCheck();
      device.dispose();
    }
  },
);

test("a saved checkpoint does not replace the turn to resume", async () => {
  const { device, commands, opened, serviceWrites } = await session(async (call) => {
    if (call === "get")
      return interrupted({
        events: [user, progress, stopped, { seq: 4, at: NOW + 1, kind: "checkpoint", data: '{"label":"Draft saved"}' }],
      });
    if (call === "say") return { job: JOB, state: "queued" };
    return {};
  });
  try {
    expect(opened).toMatchObject({ ok: true, data: { resumeSeq: 3 } });
    expect((await commands.resume.run({ job: JOB, seq: 3 })).ok).toBe(true);
    expect(serviceWrites().map(({ input }) => input)).toEqual([
      { requestId: expect.any(String), job: JOB, text: "/resume 3", soul: "", botGrants },
    ]);
  } finally {
    device.dispose();
  }
});

test("a lost resume acknowledgement refreshes the same Bot without another write", async () => {
  let sent = false;
  const { device, commands, state, serviceWrites } = await session(async (call) => {
    if (call === "get")
      return sent
        ? interrupted({
            state: "done",
            text: "Finished",
            events: [
              user,
              progress,
              stopped,
              { seq: 4, at: NOW + 1, kind: "user", data: '{"text":"Resume","resumeSeq":3}' },
              { seq: 5, at: NOW + 2, kind: "done", data: '{"text":"Finished"}' },
            ],
          })
        : interrupted();
    if (call === "say") {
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
      if (call === "get") return interrupted();
      if (call === "say") throw new Error(reason);
      return {};
    });
    try {
      expect(await commands.resume.run({ job: JOB, seq: 3 })).toMatchObject({
        ok: false,
        error: {
          messageKey: reason.startsWith("This task") ? reason : "Couldn’t resume. Check the task and try again.",
        },
      });
      expect(state().active?.state).toBe("stopped");
      expect(serviceWrites()).toHaveLength(1);
    } finally {
      device.dispose();
    }
  }
});

test("daily access unlocks only at the next UTC midnight after the interruption, even after reopening", async () => {
  const daily = { ...stopped, data: JSON.stringify({ kind: "daily", reason: DAILY }) };
  for (const now of [MIDNIGHT - 1, MIDNIGHT]) {
    const { device, commands, opened, serviceWrites } = await session(async (call) => {
      if (call === "get") return interrupted({ stopReason: DAILY, events: [user, progress, daily] });
      if (call === "say") return { job: JOB, state: "queued" };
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
  for (const item of [
    interrupted({ events: [user, { ...progress, kind: "approval_res", data: JSON.stringify({ skipped: true, allow: false }) }, stopped] }),
    interrupted({ events: [user, { ...progress, kind: "approval_req", data: JSON.stringify({ tool: "publish_city_notice" }) }, stopped] }),
    interrupted({
      events: [user, { ...progress, kind: "approval_res", data: JSON.stringify({ tool: "publish_city_archive", allow: true }) }, stopped],
    }),
    interrupted({ events: [user, progress, stopped, { seq: 4, kind: "checkpoint", at: NOW + 1, data: '{"restoredSeq":2}' }] }),
    interrupted({
      stopReason: "Your daily assistant access is paused. Contact a coordinator.",
      events: [
        user,
        progress,
        { ...stopped, data: JSON.stringify({ kind: "daily", reason: "Your daily assistant access is paused. Contact a coordinator." }) },
      ],
    }),
    interrupted({ events: [user, progress], stopReason: "Task stopped." }),
    interrupted({ events: [stopped] }),
    interrupted({
      events: [
        user,
        { ...progress, kind: "approval_req", data: '{"callId":"publish","tool":"publish_city_notice"}' },
        { ...progress, seq: 3, kind: "approval_res", data: '{"callId":"question","tool":"ask_owner","allow":true}' },
        { ...stopped, seq: 4 },
      ],
    }),
  ]) {
    const { device, commands, opened, serviceWrites } = await session(async (call) => (call === "get" ? item : {}));
    try {
      expect(opened.ok && opened.data.resumeSeq).toBeUndefined();
      expect((await commands.resume.run({ job: JOB, seq: 3 })).ok).toBe(false);
      expect(serviceWrites()).toHaveLength(0);
    } finally {
      device.dispose();
    }
  }
});

test("resume binds late, checkpointed delivery after a timeout to the last observed event", async () => {
  const archive = {
    id: "draft",
    kind: "archive_batch",
    title: "Talk",
    summary: "",
    body: JSON.stringify({ markdown: "Transcript" }),
    createdAt: NOW,
  };
  const checkpoint = { seq: 2, label: "Draft", createdAt: NOW + 4, bytes: 200 };
  const events = [
    user,
    progress,
    { ...stopped, data: '{"reason":"wall time limit reached"}' },
    { seq: 4, at: NOW + 1, kind: "plan", data: "{}" },
    { seq: 5, at: NOW + 2, kind: "deliverable", data: JSON.stringify(archive) },
    { seq: 6, at: NOW + 4, kind: "checkpoint", data: JSON.stringify(checkpoint) },
    { seq: 7, at: NOW + 5, kind: "plan", data: "{}" },
  ];
  const detail = interrupted({
    events,
    deliverables: [archive],
    checkpoints: [checkpoint],
    stopReason: "This turn reached its time limit. Send a new message with a smaller step.",
  });
  const { device, commands, opened, serviceWrites } = await session(async (call) =>
    call === "get" ? detail : call === "say" ? { job: JOB, state: "queued" } : {},
  );
  try {
    expect(opened).toMatchObject({ ok: true, data: { resumeSeq: 7 } });
    expect((await commands.resume.run({ job: JOB, seq: 3 })).ok).toBe(false);
    expect((await commands.resume.run({ job: JOB, seq: 7 })).ok).toBe(true);
    expect(serviceWrites().map((write) => write.input)).toEqual([
      { requestId: expect.any(String), job: JOB, text: "/resume 7", soul: "", botGrants },
    ]);
  } finally {
    device.dispose();
  }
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
  const { device, serviceWrites } = await session(async (call) => (call === "get" ? interrupted({ deliverables: [draft] }) : {}));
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
    async (call) => (call === "get" ? interrupted({ deliverables: [draft] }) : {}),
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
