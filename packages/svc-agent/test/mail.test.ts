import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { description } from "@pol/contract/svc/agent";
import { KeyState, memoryLimits, Quota, QuotaLedger } from "@pol/svc-kit";
import { retOf, valueProblem } from "@pol/zu";
import { expect, onTestFinished, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import type { AgentChatAnswer, AgentChatRequest } from "../src/runner.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";

const city = "did:zu:cccccccccccccccccccccccc";
const sender = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const target = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const third = "did:zu:dddddddddddddddddddddddd";
const source = { asker: sender, to: city };
const invitation = { action: "send", kind: "handoff", requestId: "req-1", text: "Review this subtitle.", to: target };
async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "pol-mail-"));
  let store = await AgentStore.open(agentDbPath(dir));
  const quota = new Quota({
    ledger: new QuotaLedger(":memory:"),
    limits: memoryLimits(),
    ai: { city, roles: () => [], aliases: () => new Map() },
  });
  const ledger = quota.ai;
  if (!ledger) throw Error();
  const config = Config({});
  const { meter } = quota.register(agentMeter(config));
  const roles = new Set([sender, target, third]);
  const roster = (owner: string, main = "demos", name = "Reviewer", groups: Record<string, string> = {}) => {
    const key = { city, owner };
    return store.rosters.save(
      key,
      store.rosters.read(key).revision,
      JSON.stringify({
        main,
        groups,
        bots: [{ id: "review", name, prompt: "Review the terminology.", icon: "star", removed: false, updatedAt: 1 }],
      }),
    );
  };
  roster(sender);
  roster(target);
  const getSandbox = () => undefined;
  const chat = vi.fn(
    async (req: AgentChatRequest): Promise<AgentChatAnswer> => ({
      text: req.messages[0]?.content.includes("independently reviewing") ? "{}" : "For your eyes only.",
      model: "test",
      tokens: 120,
      cut: false,
    }),
  );
  const start = () =>
    agentProvider({
      store,
      city,
      config,
      ledger,
      meter,
      keys: new KeyState("mock"),
      tools: new ToolRegistry(createBuiltinTools({ getSandbox, sandboxTimeoutMs: config.sandboxTimeoutMs })),
      is: (did) => !!did && roles.has(did),
      getSandbox,
      completer: { provider: "Mock", model: "test", chat },
    });
  let active = start();
  async function close() {
    active.runner.dispose();
    await active.runner.drain();
    await store.close();
  }
  async function restart() {
    await close();
    store = await AgentStore.open(agentDbPath(dir));
    active = start();
    return { store, mail: active.runner.mail, runner: active.runner };
  }
  onTestFinished(async () => {
    await close();
    quota.ledger.close();
    rmSync(dir, { force: true, recursive: true });
  });
  return { store, ...active, ledger, mail: active.runner.mail, roster, roles, chat, restart };
}

function conversation(store: AgentStore) {
  const { job } = store.createJob({ city, asker: sender, bot: "demos", slot: "assistant", think: false, ask: "Draft a request", now: 1 });
  store.updateJob(job.id, { state: "running", updatedAt: 2 });
  const active = store.getJob(job.id);
  if (!active) throw Error();
  return active;
}

test("private drafts and notifications never wake another assistant", async () => {
  const { provider, chat, mail, store } = await fixture();
  const active = conversation(store);
  const proposed = mail.tool(active, "call", { ...invitation, action: "draft" });
  expect(proposed).toMatchObject({ state: "draft" });
  const draft = mail.list(sender)[0];
  if (!draft) throw Error();
  expect(mail.list(target)).toEqual([]);
  expect(() => mail.act(target, { action: "accept", id: draft.id })).toThrow();
  expect(mail.act(sender, { action: "approve", id: draft.id }).state).toBe("pending");
  expect(mail.list(target)[0]?.text).toBe(invitation.text);
  const notice = mail.act(sender, { ...invitation, kind: "notice", requestId: "notice-1" });
  expect(notice.state).toBe("sent");
  expect(() => mail.act(target, { action: "accept", id: notice.id })).toThrow();
  const result = await provider.call("mail-list", {}, source);
  expect(valueProblem(retOf(description, "mail-list"), result)).toBeUndefined();
  for (const via of [{ holder: "guest" }, { cap: "pass" }, { to: target }, { asker: city }, { asker: "guest" }]) {
    await expect(provider.call("mail-act", invitation, { ...source, ...via })).rejects.toMatchObject({ word: "deny" });
  }
  expect(chat).not.toHaveBeenCalled();
});

test("only an accepting recipient pays and sees the specialist's private answer until sharing a reviewed reply", async () => {
  const { store, mail, runner, ledger, chat } = await fixture();
  const scope = { city, owner: target, bot: "review" };
  store.saveMemory({ ...scope, text: "Private household information", origin: "owner", now: 2 });
  store.saveMemory({
    ...scope,
    text: "Subtitle",
    skill: { name: "subtitle", summary: "Review a subtitle", steps: ["Compare line breaks"] },
    origin: "owner",
    now: 3,
  });
  const item = mail.act(sender, invitation);
  const { id } = item;
  expect(mail.act(sender, invitation)).toEqual(item);
  expect(() => mail.act(sender, { ...invitation, text: "Changed" })).toThrow();
  expect(() => mail.act(sender, { action: "accept", id })).toThrow();
  expect(() => mail.act(third, { action: "accept", id })).toThrow();
  expect(() => mail.act(target, { action: "accept", id, bot: "missing" })).toThrow();
  expect(mail.list(third)).toEqual([]);
  expect(chat).not.toHaveBeenCalled();
  const accept = { id, action: "accept", bot: "review" };
  const result = mail.act(target, accept);
  expect(mail.act(target, accept)).toEqual(result);
  expect(() => mail.act(target, { action: "reply", id, text: "Too early" })).toThrow();
  await runner.drain();
  expect(store.getJob(result.job)).toMatchObject({ bot: "review", owner: target, payer: target, asker: target, state: "done" });
  expect(mail.get(target, id)).toMatchObject({ answer: "For your eyes only.", state: "ready" });
  expect(mail.get(sender, id)).toMatchObject({ bot: "", job: "", answer: "", reply: "", state: "ready" });
  expect(chat).toHaveBeenCalledTimes(1);
  const req = chat.mock.calls[0]?.[0];
  expect(req?.tools).toBeUndefined();
  expect(JSON.stringify(req?.messages)).not.toContain("Private household information");
  expect(JSON.stringify(req?.messages)).toContain("Compare line breaks");
  expect(ledger.totals(sender).used).toBe(0);
  expect(ledger.totals(target).used).toBeGreaterThan(0);
  expect(ledger.totals(city).used).toBe(0);
  const reply = { action: "reply", id, text: "Approved excerpt" };
  mail.act(target, reply);
  mail.act(target, reply);
  expect(mail.get(sender, id)).toMatchObject({ answer: "", reply: reply.text, state: "replied" });
  expect(() => mail.act(target, { ...reply, text: "Unexpected" })).toThrow();
});

test("revoked or changed bindings, withdrawn requests, and refusals cannot start a run", async () => {
  const { mail, chat, roster, roles } = await fixture();
  const { id } = mail.act(sender, invitation);
  roster(target, "review");
  expect(() => mail.act(target, { action: "accept", id })).toThrow();
  const second = mail.act(sender, { ...invitation, requestId: "2" });
  mail.act(sender, { action: "withdraw", id: second.id });
  expect(() => mail.act(target, { action: "accept", id: second.id })).toThrow();
  const third = mail.act(sender, { ...invitation, requestId: "3" });
  mail.act(target, { action: "decline", id: third.id });
  expect(() => mail.act(target, { action: "accept", id: third.id })).toThrow();
  const fourth = mail.act(sender, { ...invitation, requestId: "4" });
  roles.delete(sender);
  expect(() => mail.act(target, { action: "accept", id: fourth.id })).toThrow();
  expect(chat).not.toHaveBeenCalled();
});

test("a private assignment uses only the selected specialist’s memory and returns to its owner", async () => {
  const { mail, runner, store, chat } = await fixture();
  store.saveMemory({ city, owner: sender, bot: "review", text: "Owner approved terms", now: 1 });
  store.saveMemory({ city, owner: sender, bot: "demos", text: "Main assistant only", now: 1 });
  const m = mail.act(sender, { ...invitation, to: sender, bot: "review" });
  await runner.drain();
  expect(mail.get(sender, m.id)).toMatchObject({ state: "replied", reply: "For your eyes only.", bot: "review" });
  expect(JSON.stringify(chat.mock.calls[0]?.[0].messages)).toContain("Owner approved terms");
  expect(JSON.stringify(chat.mock.calls[0]?.[0].messages)).not.toContain("Main assistant only");
  expect(mail.list(target)).toEqual([]);
});

test("the main assistant drafts in a personal conversation, with no cross-owner delivery until confirmation", async () => {
  const { provider, chat, runner, mail, store } = await fixture();
  chat.mockResolvedValueOnce({
    model: "test",
    tokens: 50,
    text: "",
    cut: false,
    calls: [
      {
        id: "mail-request",
        type: "function",
        function: {
          name: "pol_assistant_mail",
          arguments: JSON.stringify({ action: "draft", kind: "ask", to: target, text: "Review this paragraph." }),
        },
      },
    ],
  });
  const started = await provider.call("start", { bot: "demos", ask: "Please ask for a review.", uses: [], plugins: [] }, source);
  await runner.drain();
  expect(chat.mock.calls[0]?.[0].tools?.some((t) => t.function.name === "pol_assistant_mail")).toBe(true);
  expect(store.getJob(String(started.job))?.state).toBe("done");
  expect(mail.list(target)).toHaveLength(0);
  expect(mail.list(sender)).toMatchObject([{ state: "draft", text: "Review this paragraph." }]);
  const id = mail.list(sender)[0]?.id;
  if (!id) throw Error();
  await provider.call("mail-act", { action: "approve", id }, source);
  expect(mail.list(target)).toMatchObject([{ state: "pending", text: "Review this paragraph." }]);
  chat.mockClear();
  await provider.call("start", { bot: "review", ask: "Check the formatting.", uses: [], plugins: [] }, source);
  await runner.drain();
  expect(chat.mock.calls[0]?.[0].tools?.some((t) => t.function.name === "pol_assistant_mail")).toBe(false);
});

test("a role change while the assistant works withholds both the draft and the release", async () => {
  const { chat, roles, mail, runner } = await fixture();
  const { id } = mail.act(sender, invitation);
  chat.mockImplementationOnce(async () => {
    roles.delete(sender);
    return { text: "Never release.", model: "test", tokens: 64, cut: false };
  });
  mail.act(target, { action: "accept", id });
  await runner.drain();
  expect(mail.get(target, id)).toMatchObject({ state: "failed", answer: "", reply: "" });
  expect(() => mail.act(target, { action: "reply", id, text: "Cannot release" })).toThrow();
  expect(chat).toHaveBeenCalledTimes(1);
});

test("only the originating main conversation can follow its auto-dispatched specialist work", async () => {
  const { store, mail, runner, roster } = await fixture();
  const active = conversation(store);
  const other = conversation(store);
  const brief = { action: "draft", kind: "ask", bot: "review", text: "Review this subtitle." };
  expect(mail.tool(active, "team", { action: "team" })).toEqual([{ id: "review", name: "Reviewer" }]);
  expect(() => mail.tool(active, "invalid", { ...brief, to: target })).toThrow();
  expect(() => mail.tool(active, "invalid", { ...brief, bot: "demos" })).toThrow();
  const result = mail.tool(active, "draft", brief);
  expect(result).toMatchObject({ bot: "review", state: "running" });
  expect(mail.tool(active, "draft", brief)).toEqual(result);
  const letter = mail.list(sender)[0];
  if (!letter) throw Error();
  expect(letter).toMatchObject({ from: sender, to: sender, bot: "review", state: "running" });
  const job = mail.get(sender, letter.id).job;
  expect(job).toBeTruthy();
  await runner.drain();
  expect(store.getJob(job)).toMatchObject({ state: "done", owner: sender, payer: sender, bot: "review" });
  expect(mail.list(sender)[0]).toMatchObject({ state: "replied", reply: "For your eyes only." });
  expect(mail.tool(active, "draft", brief)).toMatchObject({
    id: letter.id,
    bot: "review",
    state: "replied",
    reply: "For your eyes only.",
  });
  for (let i = 0; i < 66; i++) mail.act(sender, { ...invitation, kind: "notice", requestId: `notice-${i}` });
  expect(mail.tool(active, "sent", { action: "outbox" })).toMatchObject([
    { id: letter.id, state: "replied", bot: "review", reply: "For your eyes only." },
  ]);
  expect(mail.tool(other, "sent", { action: "outbox" })).toEqual([]);
  const running = mail.tool(active, "second", brief);
  if (Array.isArray(running)) throw Error("expected draft receipt");
  expect(running).toMatchObject({ bot: "review", state: "running" });
  roster(sender, "review");
  expect(() => mail.tool(active, "sent", { action: "outbox" })).toThrow();
  await runner.drain();
  expect(mail.get(sender, running.id)).toMatchObject({ state: "failed" });
});

test("same-owner specialist delegation runs in-turn without approval and leaves zero unread or chat pollution on the specialist", async () => {
  const { provider, store, runner, chat } = await fixture();
  let sawInTurnReply = false;
  chat.mockImplementation(async (req) => {
    const joined = JSON.stringify(req.messages);
    if (joined.includes("independently reviewing")) {
      return { model: "test", tokens: 20, text: "{}", cut: false };
    }
    if (req.tools?.some((t) => t.function.name === "pol_assistant_mail")) {
      const toolMsg = req.messages.find((m) => m.role === "tool");
      if (!toolMsg) {
        return {
          model: "test",
          tokens: 40,
          text: "",
          cut: false,
          calls: [
            {
              id: "spec-1",
              type: "function",
              function: {
                name: "pol_assistant_mail",
                arguments: JSON.stringify({ action: "draft", kind: "ask", bot: "review", text: "Review terminology." }),
              },
            },
          ],
        };
      }
      expect(JSON.parse(String(toolMsg.content ?? "{}"))).toMatchObject({
        bot: "review",
        state: "replied",
        reply: "Terminology looks consistent.",
      });
      sawInTurnReply = true;
      return {
        model: "test",
        tokens: 25,
        text: "Reviewer confirmed the terminology.",
        cut: false,
      };
    }
    return {
      model: "test",
      tokens: 30,
      text: "Terminology looks consistent.",
      cut: false,
    };
  });

  const started = await provider.call("start", { bot: "demos", ask: "Ask Reviewer to check terminology.", uses: [], plugins: [] }, source);
  await runner.drain();

  expect(sawInTurnReply).toBe(true);
  const frame = await provider.call("get", { job: String(started.job) }, source);
  expect(frame).toMatchObject({ state: "done", text: "Reviewer confirmed the terminology." });
  expect(store.listJobsForOwner(city, sender, 20, "review")).toEqual([]);
  const home = await provider.call("bot-home", { bot: "review" }, source);
  expect(home).toMatchObject({ bot: "review", owner: sender, unread: 0 });
  expect(home.job).toBeUndefined();
  const status = await provider.call("bots-status", {}, source);
  const bots = Array.isArray(status.bots) ? (status.bots as Array<{ bot?: string; unread?: number; job?: string }>) : [];
  expect(bots.find((b) => b.bot === "review")?.unread ?? 0).toBe(0);
  expect(bots.find((b) => b.bot === "review")?.job).toBeUndefined();
});

test("stopping a turn while awaiting same-owner specialist delegation aborts cleanly without hanging", async () => {
  const { provider, store, runner, mail, chat } = await fixture();
  let specialistStarted!: () => void;
  const specialistReady = new Promise<void>((resolve) => {
    specialistStarted = resolve;
  });
  chat
    .mockResolvedValueOnce({
      model: "test",
      tokens: 40,
      text: "",
      cut: false,
      calls: [
        {
          id: "spec-abort",
          type: "function",
          function: {
            name: "pol_assistant_mail",
            arguments: JSON.stringify({ action: "draft", kind: "ask", bot: "review", text: "Long check." }),
          },
        },
      ],
    })
    .mockImplementationOnce(
      (req) =>
        new Promise<AgentChatAnswer>((_, reject) => {
          specialistStarted();
          req.signal?.addEventListener("abort", () => reject(req.signal?.reason ?? new Error("aborted")), { once: true });
        }),
    );

  const started = await provider.call("start", { bot: "demos", ask: "Run long check.", uses: [], plugins: [] }, source);
  await specialistReady;
  await provider.call("stop", { job: String(started.job) }, source);
  await runner.drain();

  expect(store.getJob(String(started.job))?.state).toBe("stopped");
  expect(mail.list(sender)[0]?.state).toBe("withdrawn");
});

test("older requests stay actionable despite notices, and a full queue only affects that sender-recipient pair", async () => {
  const { mail, roster, chat } = await fixture();
  roster(third);
  const original = mail.act(sender, invitation);
  for (let i = 0; i < 3; i++) mail.act(sender, { ...invitation, requestId: `ask-${i}` });
  for (let i = 0; i < 66; i++) mail.act(sender, { ...invitation, requestId: `notice-${i}`, kind: "notice" });
  expect(mail.list(target)).toHaveLength(36);
  expect(mail.list(target).some((m) => m.id === original.id && m.state === "pending")).toBe(true);
  expect(() => mail.act(sender, { ...invitation, requestId: "extra" })).toThrow();
  expect(mail.act(third, invitation).state).toBe("pending");
  expect(mail.act(sender, { ...invitation, requestId: "different", to: third }).state).toBe("pending");
  mail.act(target, { action: "decline", id: original.id });
  expect(mail.act(sender, { ...invitation, requestId: "extra" }).state).toBe("pending");
  expect(chat).not.toHaveBeenCalled();
});

test("restoring an interrupted paid assignment retains the request and flags billing without replay", async () => {
  const { store, mail, restart, chat } = await fixture();
  const { id } = mail.act(sender, invitation);
  const m = store.mail.read(city, target, id);
  if (!m) throw Error();
  const { job } = store.createJob({
    city,
    asker: target,
    owner: target,
    payer: target,
    bot: "review",
    slot: "assistant",
    think: false,
    ask: m.text,
    now: Date.now(),
    dispatch: { kind: "evidence", agentId: "review", room: false, local: false },
  });
  store.mail.save({ ...m, bot: "review", job: job.id, state: "running" });
  const recovered = await restart();
  await recovered.runner.drain();
  expect(recovered.store.getJob(job.id)).toMatchObject({ state: "stopped" });
  expect(recovered.mail.list(target)).toMatchObject([{ id, state: "check", answer: "" }]);
  expect(recovered.mail.act(target, { action: "accept", id })).toMatchObject({ job: job.id, state: "check" });
  expect(recovered.mail.act(sender, invitation)).toMatchObject({ id, job: "", state: "check" });
  expect(() => recovered.mail.act(target, { action: "reply", id, text: "No answer" })).toThrow();
  expect(chat).not.toHaveBeenCalled();
});

test("reading a delivered assignment keeps its separate private review eligible and only the specialist reuses the method", async () => {
  const { mail, runner, store, chat } = await fixture();
  const proposal = {
    name: "subtitle-breaks",
    lesson: "Adjacent cues can obscure sentence boundaries.",
    steps: ["Preserve clause boundaries across timed segments."],
  };
  let viewed = "";
  chat
    .mockResolvedValueOnce({ text: "A line break belongs here.", model: "test", tokens: 80, cut: false })
    .mockImplementationOnce(async () => {
      viewed = mail.list(sender)[0]?.state ?? "";
      return { text: JSON.stringify(proposal), model: "test", tokens: 80, cut: false };
    });
  mail.act(sender, { ...invitation, to: sender, bot: "review" });
  await runner.drain();
  expect(viewed).toBe("replied");
  expect(store.listBotSkillFiles(city, sender, "review").map((f) => f.slug)).toContain("subtitle-breaks");
  expect(store.listBotSkillFiles(city, sender, "demos")).toEqual([]);
  expect(store.listBotSkillFiles(city, target, "review")).toEqual([]);
  mail.act(sender, { ...invitation, to: sender, bot: "review", requestId: "second", text: "Check subtitle-breaks." });
  await runner.drain();
  expect(JSON.stringify(chat.mock.calls[2]?.[0].messages)).toContain(proposal.steps[0]);
});

test("unrelated roster edits preserve drafts, paid results, reply authorization and the originating outbox", async () => {
  const { mail, store, runner, roster, chat } = await fixture();
  const active = conversation(store);
  mail.tool(active, "external", { ...invitation, action: "draft" });
  const m = mail.list(sender)[0];
  if (!m) throw Error();
  roster(sender, "demos", "Proofreader");
  mail.act(sender, { action: "approve", id: m.id });
  mail.act(target, { action: "accept", id: m.id, bot: "review" });
  await runner.drain();
  expect(mail.get(target, m.id).state).toBe("ready");
  roster(sender, "demos", "Unrelated", { review: "Research" });
  roster(target, "demos", "Reviewer", { review: "Editorial" });
  expect(mail.list(sender)[0]).toMatchObject({ state: "ready", answer: "" });
  expect(mail.list(target)[0]).toMatchObject({ state: "ready", answer: "For your eyes only." });
  mail.act(target, { action: "reply", id: m.id, text: "Reviewed" });
  expect(mail.tool(active, "outbox", { action: "outbox" })).toMatchObject([{ id: m.id, state: "replied", reply: "Reviewed" }]);
  expect(mail.get(target, m.id).answer).toBe("For your eyes only.");
  expect(mail.get(sender, m.id).answer).toBe("");
  expect(chat).toHaveBeenCalledTimes(1);
});

test.each(["sender", "specialist", "authorization"])(
  "a changed %s blocks release while the payer retains the completed private result",
  async (change) => {
    const { mail, runner, roster, roles, chat } = await fixture();
    const { id } = mail.act(sender, invitation);
    mail.act(target, { action: "accept", id, bot: "review" });
    await runner.drain();
    expect(mail.get(target, id).state).toBe("ready");
    if (change === "sender") roster(sender, "review");
    else if (change === "specialist") roster(target, "demos", "Different specialist");
    else roles.delete(sender);
    if (change !== "authorization") expect(mail.list(sender)[0]).toMatchObject({ state: "failed", answer: "", reply: "" });
    expect(mail.list(target)[0]).toMatchObject({ state: "failed", answer: "For your eyes only.", reply: "" });
    expect(mail.get(target, id).answer).toBe("For your eyes only.");
    expect(() => mail.act(target, { action: "reply", id, text: "Must not leak" })).toThrow();
    expect(() => mail.get(third, id)).toThrow();
    expect(chat).toHaveBeenCalledTimes(1);
  },
);

test("a different specialist cannot inherit a running assignment or deliver the former specialist's private work to the main assistant", async () => {
  const { mail, runner, store, roster } = await fixture();
  const active = conversation(store);
  const input = { action: "draft", kind: "ask", text: "Check subtitle timing.", bot: "review" };
  const first = mail.tool(active, "first", input);
  await runner.drain();
  const second = mail.tool(active, "second", input);
  if (Array.isArray(first) || Array.isArray(second)) throw Error("expected draft receipts");
  roster(sender, "demos", "New reviewer");
  await runner.drain();
  expect(mail.get(sender, second.id)).toMatchObject({ state: "failed" });
  expect(mail.get(sender, first.id)).toMatchObject({ state: "replied", answer: "For your eyes only." });
  expect(mail.tool(active, "outbox", { action: "outbox" })).toEqual([]);
});

test("long approved replies can be opened in full by id only in the originating authorized main conversation", async () => {
  const { mail, runner, store, roles, roster } = await fixture();
  const active = conversation(store);
  const other = conversation(store);
  mail.tool(active, "outside", { ...invitation, action: "draft" });
  const m = mail.list(sender)[0];
  if (!m) throw Error();
  const { id } = m;
  mail.act(sender, { action: "approve", id });
  mail.act(target, { action: "accept", id });
  await runner.drain();
  const detail = { action: "outbox", id };
  expect(mail.tool(active, "unreviewed", detail)).toMatchObject([{ reply: "", truncated: false }]);
  const text = `${"a".repeat(1200)}Approved ending`;
  mail.act(target, { action: "reply", id, text });
  expect(mail.tool(active, "recent", { action: "outbox" })).toMatchObject([
    { id, reply: "a".repeat(1200), truncated: true, replyLength: text.length },
  ]);
  for (let i = 0; i < 14; i++) mail.tool(active, `extra-${i}`, { ...invitation, action: "draft" });
  expect(mail.tool(active, "full", detail)).toMatchObject([{ id, reply: text, truncated: false, replyLength: text.length }]);
  expect(mail.tool(other, "wrong", detail)).toEqual([]);
  roles.delete(target);
  expect(mail.tool(active, "revoked", detail)).toEqual([]);
  roles.add(target);
  roster(sender, "review");
  expect(() => mail.tool(active, "deposed", detail)).toThrow();
});

test("the model receives only current memory and skills when an assignment waits in the queue", async () => {
  const { mail, runner, store, chat } = await fixture();
  const scope = { city, owner: sender, bot: "review" };
  const note = store.saveMemory({ ...scope, text: "Discarded household notes", origin: "owner", now: 1 });
  const skill = store.saveMemory({
    ...scope,
    text: "Subtitle",
    skill: { name: "subtitle", summary: "Review a subtitle", steps: ["Discarded timing method"] },
    origin: "owner",
    now: 2,
  });
  mail.act(sender, { ...invitation, to: sender, bot: "review" });
  expect(chat).not.toHaveBeenCalled();
  expect(store.deleteMemory(city, sender, "review", note.id)).toBe(true);
  expect(store.deleteMemory(city, sender, "review", skill.id)).toBe(true);
  store.saveMemory({ ...scope, text: "Current approved wording", origin: "owner", now: 3 });
  store.saveMemory({
    ...scope,
    text: "Subtitle",
    skill: { name: "subtitle", summary: "Review a subtitle", steps: ["Current timing method"] },
    origin: "owner",
    now: 4,
  });
  await runner.drain();
  const wire = JSON.stringify(chat.mock.calls[0]?.[0].messages);
  expect(wire).not.toContain("Discarded household notes");
  expect(wire).not.toContain("Discarded timing method");
  expect(wire).toContain("Current approved wording");
  expect(wire).toContain("Current timing method");
});
