import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Storage } from "@pol/host";
import { asArray, asObject, KeyState, memoryQuota } from "@pol/svc-kit";
import { afterEach, expect, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { LocalDiskCheckpointStore } from "../src/checkpoints.ts";
import { readStoredBlob } from "../src/record-scope.ts";
import type { AgentChatAnswer, AgentChatRequest } from "../src/runner.ts";
import type { SandboxBackend } from "../src/sandbox.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createPiVm } from "../src/testing.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const OWNER = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const ME = { asker: OWNER, to: CITY };
const CAMERA = "/opt/pol-agent/skills/garden-creator-site/capture.mjs";
const camera = `
const shot = (view, page) =>
  "data:image/jpeg;base64," + Buffer.concat([Buffer.from([255, 216, 255]), Buffer.from(view + " " + page)]).toString("base64");
export async function captureGarden(files, focus = "") {
  const page = files.find((file) => file.path === "/index.html").bytes.toString("utf8");
  if (page.includes("overflow")) throw Error("Check 1280px Garden preview: horizontal overflow.");
  const views = { desktop: shot("desktop", page), mobile: shot("mobile", page) };
  if (!focus) return views;
  const details = ["desktop", "mobile"].flatMap((view) => ["en", "zh", "th"].map((lang) => shot(view + " " + lang + " " + focus, page)));
  return { ...views, details };
}
`;

type Reply = Partial<AgentChatAnswer>;
type Step = Reply | ((req: AgentChatRequest) => Reply | Promise<Reply>);
interface Review {
  readonly guide: string;
  readonly request: Record<string, unknown>;
  readonly images: readonly string[];
}

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});

function folder() {
  const root = mkdtempSync(join(tmpdir(), "pol-garden-rework-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function crash(root: string) {
  const copy = folder();
  cpSync(root, copy, { recursive: true, filter: (path) => !path.includes(".sqlite") && path !== join(root, "vm") });
  for (const path of ["host.sqlite", "agent/durable.sqlite"]) {
    mkdirSync(dirname(join(copy, path)), { recursive: true });
    const db = new DatabaseSync(join(root, path), { readOnly: true });
    try {
      db.prepare("vacuum into ?").run(join(copy, path));
    } finally {
      db.close();
    }
  }
  return copy;
}

let calls = 0;
const use = (name: string, input: unknown): Reply => ({
  text: "",
  calls: [{ id: `call_${++calls}`, type: "function", function: { name, arguments: JSON.stringify(input) } }],
});
const write = (page: string) => use("write", { path: "out/index.html", content: page });
const submit = (gardenFocus?: string) =>
  use("pol_deliver_draft", {
    kind: "report",
    title: "Website",
    summary: "Personal site",
    body: { garden: true },
    files: [{ path: "out/index.html" }],
    ...(gardenFocus ? { gardenFocus } : {}),
  });
const say = (text: string): Reply => ({ text });
const verdict = (kind: string, findings = "") =>
  JSON.stringify({
    desktop: "Desktop evidence.",
    mobile: "Phone evidence.",
    substitution: "The name stays.",
    composition: "retained",
    findings,
    verdict: kind,
  });
const selected = (page: string) => [
  { name: "Selected-Garden.html", mime: "text/html", text: page },
  { name: "Selected-Garden.json", mime: "application/json", text: JSON.stringify([{ path: "/index.html", name: "Selected-Garden.html" }]) },
];

async function studio(script: { readonly assistant: Step[]; readonly reviews?: string[] }, root = folder()) {
  const storage = new Storage(root);
  const store = await AgentStore.open(agentDbPath(root));
  const vm = createPiVm(join(root, "vm"));
  const computer = vm.sandbox();
  const stub = join(root, "capture.mjs");
  writeFileSync(stub, camera);
  const sandbox: SandboxBackend = { ...computer, exec: (req) => computer.exec({ ...req, code: req.code.replaceAll(CAMERA, stub) }) };
  const config = Config({});
  const { meter } = memoryQuota(() => 100_000).register(agentMeter(config));
  const asked: string[] = [];
  const results: string[] = [];
  const reviews: Review[] = [];
  const { provider, runner, gate } = agentProvider({
    city: CITY,
    config,
    store,
    storage,
    meter,
    checkpoints: new LocalDiskCheckpointStore(root),
    tools: new ToolRegistry(createBuiltinTools({ store, storage, getSandbox: () => sandbox, sandboxTimeoutMs: config.sandboxTimeoutMs })),
    getSandbox: () => sandbox,
    getPublicGateUrl: vm.getPublicGateUrl,
    keys: new KeyState("mock"),
    completer: {
      provider: "Mock",
      model: "mock-v1",
      async chat(req) {
        const base = { model: "mock-v1", tokens: 10, cut: false, text: "" };
        const guide = req.messages.find((m) => m.role === "system")?.content ?? "";
        const last = req.messages.at(-1);
        if (guide.includes("independent art director")) {
          reviews.push({
            guide,
            request: asObject(JSON.parse(last?.content ?? "{}")) ?? {},
            images: (last?.images ?? []).map((image) =>
              Buffer.from(image.split(",")[1] ?? "", "base64")
                .subarray(3)
                .toString("utf8"),
            ),
          });
          return { ...base, text: script.reviews?.shift() ?? verdict("fix", `Unscripted review ${reviews.length}.`) };
        }
        asked.push(req.messages.findLast((m) => m.role === "user")?.content ?? "");
        results.push(req.messages.findLast((m) => m.role === "tool")?.content ?? "");
        const step = script.assistant.shift() ?? say(`Unscripted reply ${asked.length}.`);
        return { ...base, ...(typeof step === "function" ? await step(req) : step) };
      },
    },
    is: () => true,
  });
  vm.attach(gate);
  await store.persist();
  const closing = new AbortController();
  const close = async () => {
    if (closing.signal.aborted) return;
    closing.abort();
    runner.dispose();
    await sandbox.dispose?.();
    await store.close();
    storage.close();
  };
  cleanups.push(close);
  let job = "";
  const call = (op: string, input: Record<string, unknown> = {}) => provider.call(op, { job, ...input }, ME);
  const shown = async () =>
    (await provider.call("view", { job }, ME)).entries
      .filter((entry) => entry.kind === "assistant" && typeof entry.text === "string" && entry.text.length > 0)
      .map((entry) => entry.text);
  const readView = async () => {
    const view = await provider.call("view", { job }, ME);
    return {
      ...view.meta,
      deliverables: view.deliverables ?? [],
      checkpoints: view.checkpoints ?? [],
      ...(view.pending !== undefined ? { pending: view.pending } : {}),
      ...(view.question !== undefined ? { question: view.question } : {}),
      live: view.live,
      entries: view.entries,
    };
  };
  const live = new Set<unknown>();
  const replies = new Map<unknown, unknown>();
  const follow = async () => {
    for await (const frame of provider.watch("view", { job }, ME, closing.signal)) {
      for (const view of [frame, await provider.call("view", { job }, ME), await provider.call("entries", { job }, ME)]) {
        if ("live" in view) live.add(asObject(view.live)?.text);
        for (const entry of asArray(view.entries) ?? []) {
          const { entryId, kind, text } = asObject(entry) ?? {};
          if (kind === "assistant") replies.set(entryId, text);
        }
      }
    }
  };
  const settle = async () => {
    const followed = follow();
    await runner.drain();
    const view = await readView();
    if (view.state === "waiting_approval") return view;
    await followed;
    expect([...replies.values()]).toEqual(await shown());
    return view;
  };
  return {
    root,
    store,
    asked,
    results,
    reviews,
    close,
    async start(ask: string, page?: string, more: Record<string, unknown> = {}) {
      const request = { bot: "studio", continueBot: true, plugins: ["garden"], uses: ["blobs", "vision"], ask, ...more };
      const started = await provider.call("start", { ...request, ...(page ? { attachments: selected(page) } : {}) }, ME);
      job = String(started.job);
      return settle();
    },
    async reopen(id: string) {
      job = id;
      return settle();
    },
    view: readView,
    send: (text: string) => call("say", { text }),
    async say(text: string) {
      await call("say", { text });
      return settle();
    },
    async resume() {
      store.updateJob(job, { maxSteps: 40, updatedAt: Date.now() });
      const stop = store.getLastTerminal(job);
      await call("say", { text: `/resume ${stop?.entryId ?? stop?.seq}` });
      return settle();
    },
    async answer(text: string) {
      await call("approve", { callId: store.getJob(job)?.pending?.callId, allow: true, input: text });
      return settle();
    },
    get job() {
      return job;
    },
    draft: () => new TextDecoder().decode(readStoredBlob(storage, store.getJob(job)?.deliverables.at(-1)?.blobs?.[0]?.cid)),
    kinds: async () =>
      (await provider.call("view", { job }, ME)).entries.map((entry) =>
        entry.kind === "status" ? String(asObject(JSON.parse(entry.data ?? "{}"))?.state ?? "status") : entry.kind,
      ),
    shown,
    live,
  };
}

const isNotice = (text: string) => text.startsWith("[Automated runtime notice");

test("a rejected site goes back to the assistant until it passes, all within the same request", async () => {
  const s = await studio({
    assistant: [
      write("<h1>Alice, no lines</h1>"),
      submit(),
      say("I removed the lines."),
      write("<h1>Alice, no lines, EN 中文</h1>"),
      submit(),
      say("The lines are gone and the language switch sits in the header."),
    ],
    reviews: [verdict("fix", "Add a visible language switch."), verdict("pass")],
  });
  const view = await s.start("Too many lines. Add a language switch.", "<h1>Alice with lines</h1>");
  expect(view).toMatchObject({ state: "done", text: "The lines are gone and the language switch sits in the header." });
  expect(view.deliverables).toHaveLength(1);
  expect(await s.shown()).toEqual(["The lines are gone and the language switch sits in the header."]);
  expect((await s.kinds()).filter((kind) => kind === "user" || kind === "stopped")).toEqual(["user"]);
  expect(s.asked[3]).toSatisfy(isNotice);
  expect(s.asked.join("\n")).not.toContain("Add a visible language switch.");
});

test.each([
  ["fix", (n: number) => verdict("fix", `Finding ${n} about the phone menu.`)],
  ["rebuild", (n: number) => verdict("rebuild", `Finding ${n} about the phone menu.`)],
  ["unavailable", (n: number) => verdict("unavailable", `Finding ${n} needs the phone menu.`)],
  ["unreadable", () => "Looks good to me."],
])("after three rounds of rework the owner gets the draft and the assistant's own words (%s)", async (_kind, review) => {
  const s = await studio({
    assistant: [1, 2, 3, 4].flatMap((n) => [
      write(`<h1>Version ${n}</h1>`),
      submit(),
      say(n < 4 ? `Version ${n} is ready.` : "The lines are gone. The phone menu is still tight."),
    ]),
    reviews: [1, 2, 3, 4].map(review),
  });
  const view = await s.start("Too many lines.", "<h1>Lines</h1>");
  expect(view).toMatchObject({ state: "done", text: "The lines are gone. The phone menu is still tight." });
  expect(view.stopReason ?? "").toBe("");
  expect(view.deliverables).toHaveLength(1);
  expect(s.draft()).toBe("<h1>Version 4</h1>");
  expect(s.reviews).toHaveLength(4);
  expect(await s.shown()).toEqual(["The lines are gone. The phone menu is still tight."]);
  expect(JSON.parse(s.results.at(-1) ?? "{}")).toMatchObject({ ok: true, review: { passed: false } });
});

test("the same limit holds when the assistant keeps resubmitting without ending its reply", async () => {
  const s = await studio({
    assistant: [
      ...[1, 2, 3, 4].flatMap((n) => [write(`<h1>Version ${n}</h1>`), submit()]),
      say("Here is the latest version. The menu needs another look."),
    ],
    reviews: [1, 2, 3, 4].map((n) => verdict("fix", `Finding ${n}.`)),
  });
  expect(await s.start("Simplify the menu.", "<h1>Menu</h1>")).toMatchObject({
    state: "done",
    text: "Here is the latest version. The menu needs another look.",
  });
  expect(s.draft()).toBe("<h1>Version 4</h1>");
  expect(s.results.at(-1)).toContain("Finding 4.");
  expect(s.reviews).toHaveLength(4);
  expect(s.asked.filter(isNotice)).toHaveLength(0);
});

test("an unchanged site is not reviewed twice, and becomes the draft on the last round", async () => {
  const s = await studio({
    assistant: [write("<h1>Only version</h1>"), ...[1, 2, 3, 4].flatMap((n) => [submit(), say(`Attempt ${n}.`)])],
    reviews: [verdict("fix", "The name is cut.")],
  });
  expect(await s.start("Make the name larger.", "<h1>Alice</h1>")).toMatchObject({ state: "done", text: "Attempt 4." });
  expect(s.draft()).toBe("<h1>Only version</h1>");
  expect(s.reviews).toHaveLength(1);
  expect(s.results.join("\n")).toContain("Revise the rejected website");
  expect(s.results.at(-1)).toContain("The name is cut.");
});

test("asking to see more of the same files does not use up a round", async () => {
  const s = await studio({
    assistant: [
      write("<h1>Version 1</h1>"),
      submit(),
      ...["#events", "#talks", "#contact"].map((focus) => submit(focus)),
      write("<h1>Version 2</h1>"),
      submit(),
      say("Delivered."),
    ],
    reviews: [
      ...["events", "talks", "contact"].map((name) => verdict("fix", `Show ${name}.`)),
      verdict("fix", "Too small."),
      verdict("pass"),
    ],
  });
  expect(await s.start("Make the name larger.", "<h1>Alice</h1>")).toMatchObject({ state: "done", text: "Delivered." });
  expect(s.draft()).toBe("<h1>Version 2</h1>");
  expect(JSON.parse(s.results.at(-1) ?? "{}").review).toBeUndefined();
});

test("an assistant that never submits again is reminded three times, then its words come with a plain reason", async () => {
  const s = await studio({
    assistant: [write("<h1>Version 1</h1>"), submit(), ...[1, 2, 3, 4].map((n) => say(`Version ${n} is ready.`))],
    reviews: [verdict("fix", "The name is cut.")],
  });
  const view = await s.start("Make the name larger.", "<h1>Alice</h1>");
  expect(view).toMatchObject({ state: "stopped", stopReason: "The website has not passed visual review and was not delivered." });
  expect(view.deliverables ?? []).toEqual([]);
  expect(s.asked.slice(3).map(isNotice)).toEqual([true, true, true]);
  expect(await s.shown()).toEqual(["Version 4 is ready."]);
});

test("resuming after the last reminder gives one more, and the next site becomes the draft", async () => {
  const s = await studio({
    assistant: [
      write("<h1>Version 1</h1>"),
      submit(),
      ...[1, 2, 3, 4, 5].map((n) => say(`Status ${n}.`)),
      write("<h1>Version 2</h1>"),
      submit(),
      say("The name is larger. The menu is still tight."),
    ],
    reviews: [verdict("fix", "The name is cut."), verdict("fix", "The menu is tight.")],
  });
  await s.start("Make the name larger.", "<h1>Alice</h1>");
  const before = s.asked.length;
  expect(await s.resume()).toMatchObject({ state: "done", text: "The name is larger. The menu is still tight." });
  expect(s.draft()).toBe("<h1>Version 2</h1>");
  expect(s.asked.slice(before).map(isNotice)).toEqual([false, true, true, true]);
});

test("a reply that goes back is never shown while it is being written", async () => {
  const drafts: unknown[] = [];
  const speak = (text: string) => async (req: AgentChatRequest) => {
    req.onDelta?.(text);
    await vi.waitFor(() => expect(s.live).toContain(text), { timeout: 250 }).catch(() => undefined);
    drafts.push((await s.view()).live?.text);
    return say(text);
  };
  const s = await studio({
    assistant: [
      write("<h1>Version 1</h1>"),
      submit(),
      speak("The site is ready."),
      write("<h1>Version 2</h1>"),
      submit(),
      speak("The name is larger now."),
    ],
    reviews: [verdict("fix", "The name is cut."), verdict("pass")],
  });
  await s.start("Make the name larger.", "<h1>Alice</h1>");
  expect(drafts).toEqual([undefined, "The name is larger now."]);
  expect([...s.live].filter(Boolean)).toEqual(["The name is larger now."]);
});

test("an earlier review never hides the answer to a new message", async () => {
  const s = await studio({
    assistant: [
      write("<h1>Version 1</h1>"),
      submit(),
      ...[1, 2, 3, 4].map((n) => say(`Status ${n}.`)),
      say("This is the current version."),
    ],
    reviews: [verdict("fix", "The name is cut.")],
  });
  await s.start("Make the name larger.", "<h1>Alice</h1>");
  const before = s.asked.length;
  expect(await s.say("Show me again.")).toMatchObject({ state: "done", text: "This is the current version." });
  expect(s.asked.slice(before)).toEqual(["Show me again."]);
});

test("a new message starts its own three rounds and can submit the same files again", async () => {
  const s = await studio({
    assistant: [
      write("<h1>Version 1</h1>"),
      submit(),
      ...[1, 2, 3, 4].map((n) => say(`Status ${n}.`)),
      submit(),
      say("Submitted again."),
      write("<h1>Version 2</h1>"),
      submit(),
      say("Fixed."),
    ],
    reviews: [verdict("fix", "The name is cut."), verdict("fix", "Still cut."), verdict("pass")],
  });
  await s.start("Make the name larger.", "<h1>Alice</h1>");
  expect(await s.say("Submit it again.")).toMatchObject({ state: "done", text: "Fixed." });
  expect(s.reviews).toHaveLength(3);
  expect(s.draft()).toBe("<h1>Version 2</h1>");
});

test("resuming a request that ran out of steps keeps the open review and can send it back again", async () => {
  const s = await studio({
    assistant: [
      write("<h1>Version 1</h1>"),
      submit(),
      say("Version 1 is ready."),
      write("<h1>Version 2</h1>"),
      say("Version 2 is written."),
      submit(),
      say("Version 2 is delivered."),
    ],
    reviews: [verdict("fix", "The name is cut."), verdict("pass")],
  });
  expect(await s.start("Make the name larger.", "<h1>Alice</h1>", { maxSteps: 4 })).toMatchObject({
    state: "stopped",
    stopReason: expect.stringContaining("step limit"),
  });
  expect(await s.resume()).toMatchObject({ state: "done", text: "Version 2 is delivered." });
  expect(s.draft()).toBe("<h1>Version 2</h1>");
});

test.each(["review", "silence"])("a restart during the automatic continuation after a %s finishes with the later reply", async (cause) => {
  let copy = "";
  const rest = [submit(), say("Second answer.")];
  const s = await studio({
    assistant: [
      write("<h1>Version 1</h1>"),
      ...(cause === "review" ? [submit(), say("First answer.")] : [say("")]),
      async () => {
        await s.store.persist();
        copy = crash(s.root);
        return write("<h1>Version 2</h1>");
      },
      ...rest,
    ],
    reviews: [...(cause === "review" ? [verdict("fix", "The name is cut.")] : []), verdict("pass")],
  });
  expect(await s.start("Make the name larger.", "<h1>Alice</h1>")).toMatchObject({ state: "done", text: "Second answer." });
  await s.close();
  const again = await studio({ assistant: [write("<h1>Version 2</h1>"), ...rest], reviews: [verdict("pass")] }, copy);
  expect(await again.reopen(s.job)).toMatchObject({ state: "done", text: "Second answer." });
  expect(again.draft()).toBe("<h1>Version 2</h1>");
  expect(await again.shown()).toEqual(["Second answer."]);
});

test("the reviewer sees the submitted site next to the version the owner selected", async () => {
  const s = await studio({
    assistant: [write("<h1>After</h1>"), submit(), write("<h1>After, larger</h1>"), submit("#name"), say("Done.")],
    reviews: [verdict("fix", "Show the name."), verdict("pass")],
  });
  await s.start("Make the name larger.", "<h1>Before</h1>");
  const [first, second] = s.reviews;
  expect(first?.request).toEqual({
    edit: "Make the name larger.",
    images: ["After, desktop", "After, phone", "Before, desktop", "Before, phone"],
  });
  expect(first?.images).toEqual(["desktop <h1>After</h1>", "mobile <h1>After</h1>", "desktop <h1>Before</h1>", "mobile <h1>Before</h1>"]);
  expect(first?.guide).toContain("Judge the After views");
  expect(second?.request.images).toEqual([
    "After, desktop",
    "After, phone",
    "After, requested section, desktop, English",
    "After, requested section, desktop, Chinese",
    "After, requested section, desktop, Thai",
    "After, requested section, phone, English",
    "After, requested section, phone, Chinese",
    "After, requested section, phone, Thai",
    "Before, desktop",
    "Before, phone",
  ]);
  expect(second?.images[2]).toBe("desktop en #name <h1>After, larger</h1>");
  expect(second?.images.slice(-2)).toEqual(["desktop <h1>Before</h1>", "mobile <h1>Before</h1>"]);
  expect(JSON.stringify([second?.guide, second?.request])).not.toContain("#name");
});

test("a later edit without a selection is compared with the draft the owner last received", async () => {
  const s = await studio({
    assistant: [
      write("<h1>First draft</h1>"),
      submit(),
      say("Here is the first draft."),
      write("<h1>Second draft</h1>"),
      submit(),
      say("Here is the second draft."),
    ],
    reviews: [verdict("pass"), verdict("pass")],
  });
  await s.start("Make the name larger.", "<h1>Selected</h1>");
  expect(await s.say("Now add a language switch.")).toMatchObject({ state: "done", text: "Here is the second draft." });
  expect(s.reviews[1]?.request.edit).toBe("Now add a language switch.");
  expect(s.reviews[1]?.images).toEqual([
    "desktop <h1>Second draft</h1>",
    "mobile <h1>Second draft</h1>",
    "desktop <h1>First draft</h1>",
    "mobile <h1>First draft</h1>",
  ]);
});

test("a selected version that cannot be photographed leaves only the submitted views", async () => {
  const s = await studio({
    assistant: [write("<h1>After</h1>"), submit(), say("The page fits now.")],
    reviews: [verdict("pass")],
  });
  expect(await s.start("The page is too wide.", "<h1>overflow</h1>")).toMatchObject({ state: "done", text: "The page fits now." });
  expect(s.reviews[0]?.images).toEqual(["desktop <h1>After</h1>", "mobile <h1>After</h1>"]);
  expect(s.reviews[0]?.request.images).toEqual(["After, desktop", "After, phone"]);
});

test("the reviewer gets the current request with the owner's corrections and answers, also after a resume", async () => {
  const s = await studio({
    assistant: [
      write("<h1>Blue</h1>"),
      submit(),
      say("The title is blue."),
      async () => {
        await s.send("Keep the photo.");
        return use("pol_ask_owner", { prompt: "Which languages?", options: ["English and Thai", "English and Chinese"] });
      },
      ...["EN", "EN ไทย", "EN ไทย switch"].map((menu) => write(`<h1>Blue, ${menu}</h1>`)),
      submit(),
      say("The switch is in the header."),
    ],
    reviews: [verdict("pass"), verdict("pass")],
  });
  await s.start("Make the title blue.", "<h1>Red</h1>", { maxSteps: 4 });
  expect(await s.say("Add a language switch.")).toMatchObject({ state: "waiting_approval" });
  expect(await s.answer("English and Thai")).toMatchObject({
    state: "stopped",
    stopReason: expect.stringContaining("step limit"),
  });
  expect(await s.resume()).toMatchObject({ state: "done", text: "The switch is in the header." });
  expect(s.reviews[1]?.request.edit).toBe("Add a language switch.\n\nKeep the photo.\n\nEnglish and Thai");
});
