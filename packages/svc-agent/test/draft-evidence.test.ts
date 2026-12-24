import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { AssistantEntry, ToolResultEntry } from "@earendil-works/pi-durable";
import { transcriptBytes } from "@pol/app-kit";
import { deliver, Storage, staticKeys } from "@pol/host";
import { KeyState, memoryQuota } from "@pol/svc-kit";
import {
  bodyCid,
  Cid,
  createGenesis,
  nextAt,
  RAW,
  randomRotationSecret,
  randomSecretKey,
  recordCid,
  resolvePath,
  rotationKey,
  secretKeySigner,
  signRecord,
  sortPrev,
  toHex,
  type ValueMap,
} from "@pol/zu";
import { expect, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { articleHarnessAccess, articleTools, readableDraft } from "../src/article-tools.ts";
import { HostAttachmentStore } from "../src/deck-audio.ts";
import { delegatedUpdate, formatDelegatedUpdate } from "../src/delegation.ts";
import { safeJobReason, UNFINISHED_ARTICLE } from "../src/draft-evidence.ts";
import {
  AgentInterruption,
  normalizeAgentRunFailure,
  PROVIDER_OVERLOADED_MESSAGE,
  PROVIDER_REQUEST_TOO_LARGE_MESSAGE,
} from "../src/interruption.ts";
import { PolSessionMetaDoc } from "../src/pi-extensions.ts";
import * as recaps from "../src/recap-sources.ts";
import { personalArticle } from "../src/recap-tracks.ts";
import { AgentStore } from "../src/store.ts";
import { ToolRegistry } from "../src/tools.ts";
import { SAMPLE_M4A } from "./fixtures/event-media.ts";

const title = "How we keep our balance";
const body = {
  lang: "en",
  lead: "A small step.",
  blocks: [
    { kind: "paragraph", text: "The group measured a step." },
    { kind: "image", caption: "A classroom demonstration.", mediaPath: "/workspace/private-slide.png" },
  ],
  captions: [{ text: "Private transcript" }],
};

async function fixture() {
  const store = await AgentStore.open(":memory:");
  const base = { city: "city", asker: "owner", bot: "author", ask: "A talk", slot: "0", think: false, now: 1 };
  const parent = store.createJob({ ...base, plugins: ["archive", "post"] }).job;
  const { id } = store.createJob({ ...base, role: "editor", profile: "writing" }).job;
  const trigger = { parentJob: parent.id, manual: true, article: { language: "en", subtitleLanguages: [] }, recap: { id: "b".repeat(32) } };
  store.recordRoutineTrigger(id, trigger, 2);
  let callCounter = 0;
  const submit = (error: string, content: unknown = body) => {
    const callId = `attempt_${++callCounter}`;
    store.recordDraftAttempt(id, { callId, inputKind: "post_article", title, body: content, at: 3 });
    store.recordDraftAttemptResult(id, callId, { isError: true, resultError: error });
  };
  return { store, parent, id, trigger, submit };
}

test.for<[string, RegExp]>([
  ["Invalid fact review response. Retry the review before delivery.", /fact review.*invalid/i],
  ["Fact review reached its output limit. Stop and report the incomplete review.", /fact review.*limit/i],
])("an interrupted writer reports an existing unapproved draft and explains %s", async ([error, reason], { onTestFinished }) => {
  const { store, parent, id, submit } = await fixture();
  onTestFinished(() => store.close());
  submit(error);
  store.finishJob(id, { state: "stopped", reason: new AgentInterruption("no_progress").message }, 5);
  expect(store.recapsForChat(parent, id)[0]).toMatchObject({ state: "stopped", articleCount: 0, deliveryAttempted: true });
  const status = await store.reviewStatus(parent, id);
  expect(status).toMatchObject({
    job: id,
    state: "stopped",
    articleCount: 0,
    candidate: { title, approved: false, blockCount: 2 },
  });
  expect(status?.reason).toMatch(reason);
  expect(JSON.stringify(status)).not.toContain(body.lead);
  const text = (await store.readDraft(parent, id))?.text;
  expect(text).toContain(body.lead);
  expect(text).toContain("The group measured a step.");
  expect(text).toContain("A classroom demonstration.");
  expect(text).not.toMatch(/private-slide|Private transcript/);
  expect(await store.reviewStatus({ ...parent, id: "another-chat" }, id)).toBeUndefined();
  expect(await store.reviewStatus({ ...parent, plugins: ["post"] }, id)).toBeUndefined();
  expect(await store.reviewStatus({ ...parent, bot: "other" }, id)).toBeUndefined();
  expect(await store.reviewStatus({ ...parent, cap: "pass" }, id)).toBeUndefined();
});

test("the writer reports connection failure without guessing about an earlier review or leaking diagnostics", async ({
  onTestFinished,
}) => {
  const { store, parent, id, submit } = await fixture();
  onTestFinished(() => store.close());
  submit("Invalid fact review response. Retry the review before delivery.");
  store.recordTurnInput(id, { kind: "user", text: "continue", resumeSeq: 3, at: 6 });
  const error = "The assistant took too long to connect. Try again.";
  store.finishJob(id, { state: "failed", word: "busy", error }, 7);
  expect(store.recapsForChat(parent, id)[0]?.reason).toBe(error);
  expect(await store.reviewStatus(parent, id)).toMatchObject({ reason: error, candidate: { title } });
  submit("secret diagnostic");
  store.finishJob(id, { state: "failed", word: "busy", error: "private error" }, 8);
  expect(JSON.stringify(await store.reviewStatus(parent, id))).not.toMatch(/private error|secret diagnostic/);
});

test("the writer's last words reach the chat until the job runs again", async ({ onTestFinished }) => {
  const { store, parent, id } = await fixture();
  onTestFinished(() => store.close());
  const text = "The recording has no usable speech.";
  store.recordShownReply(id, text);
  store.finishJob(id, { state: "stopped", reason: UNFINISHED_ARTICLE }, 4);
  expect(await store.readDraft(parent, id)).toMatchObject({ reply: text, status: { reason: UNFINISHED_ARTICLE } });
  expect(JSON.stringify(await store.reviewStatus(parent, id))).not.toContain(text);
  const stopSeq = store.getLastTerminal(id)?.seq ?? 4;
  store.recordTurnInput(id, { kind: "user", text: "Resume", resumeSeq: stopSeq, at: 5 });
  store.finishJob(id, { state: "stopped", reason: "step limit reached" }, 6);
  expect((await store.readDraft(parent, id))?.reply).toBeUndefined();
});

test("only complete prose from the current materials is supplied and a verified delivery takes priority", async ({ onTestFinished }) => {
  const { store, parent, id, submit, trigger } = await fixture();
  onTestFinished(() => store.close());
  submit("Invalid fact review response. Retry the review before delivery.");
  store.recordRoutineTrigger(id, { ...trigger, recap: { id: "a".repeat(32) } }, 5);
  store.finishJob(id, { state: "failed", error: "private", word: "busy" }, 6);
  expect((await store.readDraft(parent, id))?.text).toBeUndefined();
  expect(await store.reviewStatus(parent, id)).not.toHaveProperty("candidate");
  submit("invalid", { blocks: [{ kind: "image", caption: "Unaccepted" }] });
  expect((await store.readDraft(parent, id))?.text).toBeUndefined();
  submit("invalid", { blocks: [{ kind: "paragraph", text: "x".repeat(100_000) }] });
  const preview = (await store.readDraft(parent, id))?.text;
  expect(preview?.length).toBeLessThanOrEqual(64_000);
  expect(preview).toMatch(/truncated/i);
  const article = { id: "accepted", title: "Revised" };
  const accepted = { blocks: [{ kind: "paragraph", text: "Final paragraph" }] };
  store.addDeliverable(id, { ...article, kind: "post_article", summary: "", body: JSON.stringify(accepted), createdAt: 8 }, 8);
  store.finishJob(id, { state: "done", steps: 3, tokens: 1, verified: true }, 9);
  const status = await store.reviewStatus(parent, id);
  expect(status).toMatchObject({ articleCount: 1, article });
  expect(status).not.toHaveProperty("candidate");
  expect(status).not.toHaveProperty("reason");
  expect((await store.readDraft(parent, id))?.text).toContain("Final paragraph");
});

test("reads the actual Pi draft and matching failed verdict without exposing diagnostics or foreign conversations", async ({
  onTestFinished,
}) => {
  const { store, parent, id } = await fixture();
  onTestFinished(() => store.close());
  const conversationId = await store.ensureHomeConversation(id, 1);
  if (!conversationId) throw new Error("No writing conversation");
  const tool = "deliver_draft";
  const callId = "attempt";
  const { input, result } = await store.runtime.harness.commit(async (tx) => {
    const meta = await tx.doc(PolSessionMetaDoc, conversationId);
    meta.jobId = id;
    meta.owner = parent.owner;
    meta.city = parent.city;
    meta.asker = parent.asker;
    const input = await tx.appendEntry(AssistantEntry, conversationId, {
      model: [
        {
          role: "assistant",
          provider: "openai",
          api: "openai-completions",
          model: "mock",
          timestamp: 2,
          stopReason: "toolUse",
          usage: {
            input: 1,
            output: 1,
            totalTokens: 2,
            cacheRead: 0,
            cacheWrite: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          content: [{ type: "toolCall", id: callId, name: tool, arguments: { kind: "post_article", title, body } }],
        },
      ],
    });
    const error = "Invalid fact review response. Retry the review before delivery.";
    const result = await tx.appendEntry(ToolResultEntry, conversationId, {
      data: { diagnostics: [{ severity: "info", message: "Provider details" }] },
      model: [
        {
          role: "toolResult",
          toolCallId: callId,
          toolName: tool,
          timestamp: 3,
          isError: true,
          content: [
            { type: "text", text: JSON.stringify({ ok: false, error }) },
            { type: "text", text: "<harness>Provider details</harness>" },
          ],
        },
      ],
    });
    return { input, result };
  }, BACKGROUND_CONTEXT);
  store.recordDraftAttempt(id, { callId, durableConversation: conversationId, callEntryId: Number(input.id), at: 3 });
  store.recordDraftAttemptResult(id, callId, { durableConversation: conversationId, resultEntryId: Number(result.id), isError: true });
  store.finishJob(id, { state: "stopped", reason: new AgentInterruption("no_progress").message }, 5);
  expect(JSON.stringify(store.draftAttempts(id))).not.toContain(body.lead);
  expect(await store.reviewStatus(parent, id)).toMatchObject({
    candidate: { title },
    reason: expect.stringMatching(/fact review.*invalid/i),
  });
  expect((await store.readDraft(parent, id))?.text).toContain(body.lead);
  await store.runtime.harness.commit(async (tx) => {
    const meta = await tx.doc(PolSessionMetaDoc, conversationId);
    meta.owner = "elsewhere";
  }, BACKGROUND_CONTEXT);
  expect(await store.reviewStatus(parent, id)).not.toHaveProperty("candidate");
  expect((await store.readDraft(parent, id))?.text).toBeUndefined();
});

test("a pending review cannot return private draft evidence after the owner removes Post access", async ({ onTestFinished }) => {
  const { store, parent, id, submit } = await fixture();
  onTestFinished(() => store.close());
  submit("Invalid fact review response. Retry the review before delivery.");
  store.finishJob(id, { state: "stopped", reason: new AgentInterruption("no_progress").message }, 5);
  const status = store.reviewStatus(parent, id);
  const draft = store.readDraft(parent, id);
  store.updateJob(parent.id, { plugins: ["archive"], updatedAt: 6 });
  expect(await status).toBeUndefined();
  expect(await draft).toBeUndefined();
  expect(await store.reviewStatus(parent, "missing")).toBeUndefined();
  expect(await store.readDraft(parent, "missing")).toBeUndefined();
});

test("a late visibility check cannot attach a new manuscript to an earlier notification", async ({ onTestFinished }) => {
  const { delegatedUpdate } = await import("../src/delegation.ts");
  const { store, parent, id, submit, trigger } = await fixture();
  onTestFinished(() => store.close());
  const link = { ...trigger, followUp: true };
  store.recordRoutineTrigger(id, link, 2);
  submit("Invalid fact review response.");
  store.finishJob(id, { state: "failed", error: "private", word: "busy" }, 5);
  const ref = { job: id, seq: store.getLastTerminal(id)?.seq ?? store.getJob(id)!.inputSeq };
  expect(await delegatedUpdate(store, parent, ref, async () => true)).toMatchObject({ draft: expect.stringContaining(body.lead) });
  const report = await delegatedUpdate(store, parent, ref, async () => {
    store.updateJob(id, { state: "running", updatedAt: 6 });
    store.recordRoutineTrigger(id, { ...link, recap: { id: "c".repeat(32) } }, 7);
    submit("Invalid fact review response.", { text: "Changed manuscript" });
    store.finishJob(id, { state: "failed", error: "private", word: "busy" }, 8);
    return true;
  });
  expect(report).toEqual({ job: id, unavailable: true });
});

test("retrying after a failed styled Recap or failed waitingFor Recap spawns a new queued job with articleStyles", async ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), "pol-recap-retry-"));
  const storage = new Storage(dir);
  const store = await AgentStore.open(":memory:");
  const cfg = Config({});
  const { meter } = memoryQuota(() => 500_000).register(agentMeter(cfg));
  const { runner } = agentProvider({
    config: cfg,
    city: "city",
    store,
    storage,
    meter,
    tools: new ToolRegistry(),
    keys: new KeyState("mock"),
    completer: { provider: "Mock", model: "test", chat: async () => ({ text: "ok", model: "test", tokens: 1, cut: false }) },
    getSandbox: () => undefined,
    is: (asker) => asker === "owner",
  });
  onTestFinished(async () => {
    runner.dispose();
    await store.close();
    storage.close();
    rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  vi.spyOn(recaps, "recapVersion").mockReturnValue("v1");
  const parent = store.createJob({
    city: "city",
    asker: "owner",
    owner: "owner",
    bot: "pol",
    ask: "Draft recap",
    slot: "assistant",
    think: false,
    plugins: ["archive", "post"],
    now: 1,
  }).job;
  store.updateJob(parent.id, { state: "running", updatedAt: 2 });
  const convId = await store.ensureHomeConversation(parent.id);
  const styles = articleHarnessAccess(store.runtime.harness, convId);
  let promptSeq = 1;
  const tools = articleTools(parent, {
    city: "city",
    store,
    storage,
    attachments: new HostAttachmentStore(),
    start: runner.start.bind(runner),
    isCoordinator: (asker) => asker === "owner",
    canUseChatMemory: () => true,
    canRead: async () => true,
    source: () => ({ directOwnerTurn: true, promptSeq, context: { articleStyles: ["headings"] } }),
    foreground: true,
    signal: undefined,
    styles,
  });

  const onArticle = tools.onArticle;
  if (!onArticle) throw new Error("Missing onArticle");
  const selection = "e".repeat(32);
  const recapSource = {
    id: selection,
    event: "city~talk",
    from: ["city~audio"],
    recording: "audio-cid",
    transcript: "transcript-cid",
    reviewOnly: true,
    pictures: [],
  };
  const preparedRecap = {
    source: recapSource,
    version: "v1",
    published: false,
    title: "Talk",
    material: "audio",
    attempt: 0,
    attachments: [],
  };
  const first = await onArticle(
    selection,
    { brief: "Write recap", allowTranscriptOnly: false, language: "en", subtitleLanguages: [] },
    async () => preparedRecap,
  );
  expect(first.state).toBe("queued");
  expect(await styles?.readStyledArticle()).toBe(first.job);
  expect(personalArticle(store.recapTrigger(first.job))?.articleStyles).toEqual(["headings"]);

  store.finishJob(first.job, { state: "failed", word: "busy", error: "OpenRouter failed (400)", kind: "provider" }, 4);
  promptSeq = 2;
  const second = await onArticle(
    selection,
    { brief: "Write recap", allowTranscriptOnly: false, language: "en", subtitleLanguages: [] },
    async () => preparedRecap,
  );
  expect(second.job).not.toBe(first.job);
  expect(second.state).toBe("queued");
  expect(await styles?.readStyledArticle()).toBe(second.job);
  expect(personalArticle(store.recapTrigger(second.job))?.articleStyles).toEqual(["headings"]);

  const waitTarget = { event: "city~upcoming", status: "missing_recording" as const };
  const waitFirst = await onArticle(waitTarget, {
    brief: "Draft when uploaded",
    allowTranscriptOnly: false,
    language: "en",
    subtitleLanguages: [],
  });
  expect(waitFirst).toMatchObject({ state: "queued", waitingFor: "missing_recording" });
  store.finishJob(waitFirst.job, { state: "failed", word: "busy", error: "The assistant took too long to connect. Try again." }, 5);

  const waitRetry = await onArticle(waitTarget, {
    brief: "Draft when uploaded",
    allowTranscriptOnly: false,
    language: "en",
    subtitleLanguages: [],
  });
  expect(waitRetry.job).not.toBe(waitFirst.job);
  expect(waitRetry).toMatchObject({ state: "queued", waitingFor: "missing_recording" });
});

test("followDelegations and delegatedUpdate preserve failed state and sanitized reason for existingArticle and waitingFor step-0 failures, and standalone resume keeps foreground false", async ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), "pol-recap-delegation-"));
  let nowMs = 1_797_050_000_000;
  const storage = new Storage(dir, { now: () => nowMs });
  const store = await AgentStore.open(":memory:");
  const citySigner = secretKeySigner(randomSecretKey());
  const hostSigner = secretKeySigner(randomSecretKey());
  const { did: CITY } = await createGenesis({
    rotation: rotationKey("p256", randomRotationSecret("p256")),
    zuKeys: [citySigner.pub],
  });
  const { did: OWNER } = await createGenesis({
    rotation: rotationKey("p256", randomRotationSecret("p256")),
    zuKeys: [hostSigner.pub],
  });
  const resolver = staticKeys({ [CITY]: [citySigner.pub], [OWNER]: [hostSigner.pub] });
  const writeRawBlob = (bytes: Uint8Array) => {
    const cid = Cid.of(RAW, bytes);
    const target = join(dir, "blobs", toHex(cid.digest.subarray(0, 1)), cid.toString());
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(`${target}.tmp`, bytes);
    renameSync(`${target}.tmp`, target);
    return { cid: cid.toString(), size: bytes.byteLength };
  };
  const put = async (by: string, signer: ReturnType<typeof secretKeySigner>, type: string, key: string, recBody: ValueMap) => {
    const held = storage.existing(by)?.atPath(type, key) ?? [];
    const { current } = resolvePath(held, storage.lookup);
    const prev = sortPrev(current.map((r) => r.cid));
    const last = held.reduce((m, r) => Math.max(m, Number(r.header.at)), Number.NEGATIVE_INFINITY);
    const bCid = bodyCid(recBody);
    nowMs += 10;
    const signed = await signRecord(
      {
        by,
        to: CITY,
        type,
        key,
        at: nextAt(
          nowMs,
          current.map((r) => r.header.at),
          Number.isFinite(last) ? last : undefined,
        ),
        ...(prev.length > 0 ? { prev } : {}),
        body: bCid,
      },
      signer,
    );
    const cid = recordCid(signed);
    const res = await deliver({ storage, keys: resolver }, { recs: [signed], blocks: { [bCid.toString()]: recBody } });
    expect(res[cid.toString()]).toBe("ok");
  };
  const is = (_did: string | undefined, who: import("@pol/svc-kit").Who) => who === "resident" || who === "coordinator" || who === "anyone";

  const cfg = Config({});
  const { meter } = memoryQuota(() => 500_000).register(agentMeter(cfg));
  let failNextModelCall = false;
  const { runner } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    storage,
    meter,
    tools: new ToolRegistry(),
    keys: new KeyState("mock"),
    completer: {
      provider: "Mock",
      model: "test",
      chat: async () => {
        if (failNextModelCall) {
          failNextModelCall = false;
          throw new Error("Temporary upstream timeout");
        }
        return { text: "Resumed ok", model: "test", tokens: 5, cut: false };
      },
    },
    getSandbox: () => undefined,
    is,
  });
  onTestFinished(async () => {
    runner.dispose();
    await store.close();
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const evRef = `${OWNER}~published-talk`;
  await put(OWNER, hostSigner, "ev/event", "published-talk", {
    title: "Published Workshop",
    about: "",
    place: "Hall",
    start: nowMs - 3_600_000,
    end: nowMs - 600_000,
  });
  const audio = writeRawBlob(SAMPLE_M4A);
  const tr = writeRawBlob(transcriptBytes({ segs: [{ t: 0, d: 8_000, sp: "1", text: "Measured clock drift." }] }));
  const takeRef = `${CITY}~venue-take`;
  await put(CITY, citySigner, "tape/take", "venue-take", {
    event: evRef,
    title: "Published Workshop",
    start: nowMs - 3_600_000,
    end: nowMs - 3_592_000,
    text: { file: tr.cid, size: tr.size },
    parts: [{ n: 0, file: audio.cid, mime: "audio/mp4", size: audio.size, dur: 8_000, t0: 0, lv: "5" }],
  });
  const articleFile = writeRawBlob(
    new TextEncoder().encode(
      JSON.stringify({
        lang: "en",
        title: "Existing Recap",
        lead: "Already published.",
        sections: [{ title: "Drift", t: 0, paragraphs: [{ text: "Measured clock drift." }] }],
      }),
    ),
  );
  await put(OWNER, hostSigner, "arc/article", "recap-existing:en", {
    kind: "recap",
    work: "recap-existing",
    event: evRef,
    from: [takeRef],
    lang: "en",
    title: "Existing Recap",
    file: articleFile.cid,
    size: articleFile.size,
  });

  const materials = await recaps.eventMaterials({ city: CITY, storage, now: nowMs, is }, { event: evRef, privateDraft: true });
  const prepared = await materials.prepare?.(true);
  if (!prepared) throw new Error("Expected privateDraft recap source for published event");
  expect(prepared.published).toBe(true);
  expect(await recaps.recapStillPublic({ city: CITY, storage, now: nowMs, is }, prepared.source, "delivery")).toBe(false);
  expect(await recaps.recapStillPublic({ city: CITY, storage, now: nowMs, is }, prepared.source, "privateDraft")).toBe(true);

  const parent = store.createJob({
    city: CITY,
    asker: OWNER,
    owner: OWNER,
    bot: "pol",
    ask: "Draft recap",
    slot: "assistant",
    think: false,
    plugins: ["archive", "post"],
    now: 1,
  }).job;
  store.recordTurnInput(parent.id, { kind: "user", text: "Draft recap", at: 1 });
  store.finishJob(parent.id, { state: "done", steps: 1, tokens: 10, verified: true }, 2, { text: "Started." });

  const existingChild = store.createJob({
    city: CITY,
    asker: OWNER,
    owner: OWNER,
    bot: "pol",
    role: "editor",
    profile: "writing",
    ask: "Brief",
    slot: "writing",
    think: true,
    now: 2,
  }).job;
  store.recordRoutineTrigger(
    existingChild.id,
    {
      parentJob: parent.id,
      manual: true,
      followUp: true,
      recap: prepared.source,
      article: { language: "en", subtitleLanguages: [], existingArticle: true },
    },
    3,
  );
  const timeoutError = "The assistant took too long to connect. Try again.";
  store.finishJob(existingChild.id, { state: "failed", word: "busy", error: timeoutError }, 4);

  expect(await readableDraft(store.getJob(existingChild.id)!, store, storage, CITY, () => nowMs, is)).toBe(true);
  const existingUpdate = await delegatedUpdate(
    store,
    store.getJob(parent.id)!,
    { job: existingChild.id, seq: store.getLastTerminal(existingChild.id)?.seq ?? store.getJob(existingChild.id)!.inputSeq },
    (child) => readableDraft(child, store, storage, CITY, () => nowMs, is),
  );
  expect(existingUpdate).toMatchObject({
    job: existingChild.id,
    state: "failed",
    reason: timeoutError,
    stepCount: 0,
    articleCount: 0,
  });

  await runner.drain();
  store.finishJob(parent.id, { state: "done", steps: 1, tokens: 10, verified: true }, 5, { text: "Checked." });
  const waitingChild = store.createJob({
    city: CITY,
    asker: OWNER,
    owner: OWNER,
    bot: "pol",
    role: "editor",
    profile: "writing",
    ask: "Brief",
    slot: "writing",
    think: true,
    now: 6,
  }).job;
  store.recordRoutineTrigger(
    waitingChild.id,
    {
      parentJob: parent.id,
      manual: true,
      followUp: true,
      waitingFor: { event: evRef, status: "missing_recording" },
      article: { language: "en", subtitleLanguages: [] },
    },
    7,
  );
  store.finishJob(waitingChild.id, { state: "failed", word: "busy", error: timeoutError }, 8);
  const waitingSeq = store.getLastTerminal(waitingChild.id)?.seq ?? store.getJob(waitingChild.id)!.inputSeq;
  expect(store.getActiveDelegation(parent.id)).toMatchObject({ job: waitingChild.id, seq: waitingSeq });

  const waitingUpdate = await delegatedUpdate(store, store.getJob(parent.id)!, { job: waitingChild.id, seq: waitingSeq }, (child) =>
    readableDraft(child, store, storage, CITY, () => nowMs, is),
  );
  expect(waitingUpdate).toEqual({
    job: waitingChild.id,
    state: "failed",
    reason: timeoutError,
    unavailable: true,
  });
  await runner.drain();

  failNextModelCall = true;
  const standalone = runner.start(
    OWNER,
    {
      id: "auto-standalone-1",
      owner: OWNER,
      bot: "pol",
      continueBot: false,
      role: "general",
      plugins: [],
      ask: "Prepare standalone routine summary.",
    },
    {
      kind: "routine",
      eventPayload: {
        routineId: "rt-standalone",
        name: "Daily summary",
        triggerKind: "schedule",
      },
      incrementUnreadOnDone: true,
    },
  );
  await runner.drain();
  expect(store.getJob(standalone.job)?.state).toBe("failed");
  expect(store.hasBackgroundOrigin(standalone.job)).toBe(true);
  const failTerm = store.getLastTerminal(standalone.job);
  const failSeq = failTerm?.entryId ?? failTerm?.seq ?? store.getJob(standalone.job)!.inputSeq;
  runner.say(OWNER, standalone.job, `/resume ${failSeq}`);
  await runner.drain();
  expect(store.getJob(standalone.job)?.state).toBe("done");
  const standaloneConv = await store.homeConversation(standalone.job);
  expect(standaloneConv).toBeDefined();
  const meta = standaloneConv ? await store.runtime.harness.snapshot(PolSessionMetaDoc, standaloneConv, BACKGROUND_CONTEXT) : undefined;
  expect(meta?.foreground).toBe(false);
});

test("formatDelegatedUpdate wraps child outcomes in <helper_result> and normalizeAgentRunFailure scrubs secrets, paths, stacks, and DB diagnostics", async ({
  onTestFinished,
}) => {
  const { store, parent, id, trigger } = await fixture();
  onTestFinished(() => store.close());

  store.recordRoutineTrigger(id, { ...trigger, followUp: true }, 9);
  store.finishJob(id, { state: "failed", word: "busy", error: PROVIDER_OVERLOADED_MESSAGE, kind: "provider" }, 10);
  expect(safeJobReason(store.getJob(id)!)).toBe(PROVIDER_OVERLOADED_MESSAGE);

  const failedReport = await delegatedUpdate(
    store,
    parent,
    { job: id, seq: store.getLastTerminal(id)?.seq ?? store.getJob(id)!.inputSeq },
    async () => true,
  );
  expect(failedReport).toBeDefined();
  const failedPrompt = formatDelegatedUpdate(failedReport!);
  expect(failedPrompt).toContain(`<helper_result from="${id}" status="failed">`);
  expect(failedPrompt).toContain(PROVIDER_OVERLOADED_MESSAGE);
  expect(failedPrompt).toContain("Tell the user briefly that it could not finish and why.");

  store.finishJob(id, { state: "failed", word: "busy", error: "private details", kind: "provider" }, 11);
  expect(safeJobReason(store.getJob(id)!)).toBeUndefined();
  const redactedReport = await delegatedUpdate(
    store,
    parent,
    { job: id, seq: store.getLastTerminal(id)?.seq ?? store.getJob(id)!.inputSeq },
    async () => true,
  );
  const redactedPrompt = formatDelegatedUpdate(redactedReport!);
  expect(redactedPrompt).not.toContain("private details");
  expect(redactedPrompt).toContain(`<helper_result from="${id}" status="failed">`);

  store.finishJob(id, { state: "failed", word: "busy", error: PROVIDER_REQUEST_TOO_LARGE_MESSAGE }, 12);
  expect(safeJobReason(store.getJob(id)!)).toBe(PROVIDER_REQUEST_TOO_LARGE_MESSAGE);

  const article = { id: "art-1", title: "Fermentation Notes" };
  store.addDeliverable(
    id,
    {
      ...article,
      kind: "post_article",
      summary: "Notes",
      body: JSON.stringify({ blocks: [{ kind: "paragraph", text: "Measured brine pH." }] }),
      createdAt: 13,
    },
    13,
  );
  store.finishJob(id, { state: "done", steps: 2, tokens: 20, verified: true }, 14);
  const completedReport = await delegatedUpdate(
    store,
    parent,
    { job: id, seq: store.getLastTerminal(id)?.seq ?? store.getJob(id)!.inputSeq },
    async () => true,
  );
  const completedPrompt = formatDelegatedUpdate(completedReport!);
  expect(completedPrompt).toContain(`<helper_result from="${id}" status="completed">`);
  expect(completedPrompt).toContain("Fermentation Notes");

  const leaked = new Error(
    "Connect failed with key city-secret-token-99 and Bearer sk-live-12345 at /srv/pol/packages/svc-agent/src/runner.ts:512:9\n    at Object.execute (/srv/pol/packages/svc-agent/src/runner.ts:512:9)",
  );
  const scrubbed = normalizeAgentRunFailure(leaked, ["city-secret-token-99"]);
  expect(scrubbed.message).not.toContain("city-secret-token-99");
  expect(scrubbed.message).not.toContain("sk-live-12345");
  expect(scrubbed.message).not.toContain("/srv/pol/");
  expect(scrubbed.message).not.toContain("at Object.execute");
  expect(scrubbed.message).toContain("[redacted]");
  expect(scrubbed.message).toContain("[path]");

  const dbErr = new Error("SQLITE_BUSY: database is locked");
  expect(normalizeAgentRunFailure(dbErr).message).toBe("Internal server error");
});
