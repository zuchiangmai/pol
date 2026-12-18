import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CityServiceHub, KeyState, memoryQuota } from "@pol/svc-kit";
import { expect, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import type { AgentChatAnswer, AgentChatRequest } from "../src/pi-models.ts";
import * as preview from "../src/preview-codex.ts";
import { AgentStore, agentDbPath, teamComputerKey } from "../src/store.ts";
import { createPiVm } from "../src/testing.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";

const city = "did:zu:cccccccccccccccccccccccc";
const asker = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const bot = "self-garden-a";
const ask = "Create a personal site";
const bytes = Buffer.from("<!doctype html><h1>One person</h1>");
const call = (name: string, args: object) => ({
  text: "",
  calls: [{ id: name, type: "function", function: { name, arguments: JSON.stringify(args) } }],
});
const design = call("pol_garden_design", { brief: ask, materials: "Verified work" });
const deliver = call("pol_deliver_draft", {
  kind: "report",
  title: "Website",
  summary: "Draft",
  body: { garden: true },
  files: [{ path: "out/index.html" }],
});
const early = { text: "Done without a receipt." };
const review = {
  text: JSON.stringify({
    verdict: "pass",
    desktop: "Readable",
    mobile: "Readable",
    substitution: "Unique",
    composition: "specific",
    scores: { identity: 23, art: 18, originality: 14, usability: 9, work: 9, contact: 9, delivery: 8 },
    findings: "",
  }),
};

async function run(answers: Partial<AgentChatAnswer>[], privateModel = true, selected = false, retry?: { ask: string; say?: boolean }) {
  const root = mkdtempSync(join(tmpdir(), "garden-complete-"));
  const store = new AgentStore(agentDbPath(root));
  const vm = createPiVm(join(root, "vm"));
  const sandbox = vm.sandbox();
  const exec = sandbox.exec.bind(sandbox);
  let rendered = bytes;
  let captures = 0;
  vi.spyOn(sandbox, "exec").mockImplementation(async (req) => {
    if (req.code.includes("captureGarden") && selected && ++captures === 2) rendered = Buffer.from("<!doctype html><h1>Revised</h1>");
    const data = req.code.includes("commission.md")
      ? { commission: "Independent commission", images: [] }
      : req.code.includes("captureGarden")
        ? {
            desktop: "data:image/jpeg;base64,/9j/AA==",
            mobile: "data:image/jpeg;base64,/9j/AQ==",
            hashes: [createHash("sha256").update(rendered).digest("hex")],
          }
        : req.code.includes("resolveExisting(args.relPath)")
          ? { b64: rendered.toString("base64") }
          : undefined;
    return data ? { stdout: JSON.stringify(data), stderr: "", exitCode: 0 } : exec(req);
  });
  const config = Config({});
  const requests: AgentChatRequest[] = [];
  const chat = async (req: AgentChatRequest) => {
    requests.push(req);
    return { model: privateModel ? preview.previewResponseModel : "mock", tokens: 20, cut: false, ...early, ...answers.shift() };
  };
  const route = vi.spyOn(preview, "previewCodex").mockReturnValue(
    privateModel
      ? {
          owner: asker,
          bots: [bot],
          socket: 123,
          model: "gpt-6.3-astra",
          provider: "Codex",
          complete: (_, req) => chat(req),
        }
      : undefined,
  );
  const { runner, gate } = agentProvider({
    config,
    city,
    store,
    meter: memoryQuota().register(agentMeter(config)).meter,
    keys: new KeyState(privateModel ? undefined : "mock"),
    hub: new CityServiceHub({ root, city, env: {} }),
    getCitySite: () => "https://polis.exe.xyz",
    getSandbox: () => sandbox,
    getPublicGateUrl: vm.getPublicGateUrl,
    tools: new ToolRegistry(createBuiltinTools({ getSandbox: () => sandbox, sandboxTimeoutMs: config.sandboxTimeoutMs })),
    completer: { provider: "Mock", model: "mock", chat },
    is: () => true,
  });
  vm.attach(gate);
  try {
    const attachments = selected
      ? [
          { name: "Selected-Garden.html", mime: "text/html", text: bytes.toString() },
          { name: "Selected-Garden.json", mime: "application/json", text: '[{"name":"Selected-Garden.html","path":"/index.html"}]' },
        ]
      : [];
    if (retry) attachments.push({ name: "bio.txt", mime: "text/plain", text: "Verified work" });
    const input = {
      bot,
      ask,
      attachments,
      role: "general",
      continueBot: true,
      uses: ["blobs", "vision"],
      plugins: ["garden"],
    };
    const lost = retry ? vi.spyOn(sandbox, "exportWorkspace").mockResolvedValue(new Uint8Array()) : undefined;
    const { job } = runner.start(asker, input);
    await runner.drain();
    if (retry) {
      lost?.mockRestore();
      const prior = store.getJob(job);
      expect(prior).toMatchObject({ state: "stopped", deliverables: [] });
      expect(prior?.checkpoints.length).toBeGreaterThan(0);
      for (const checkpoint of prior?.checkpoints ?? []) {
        expect(store.getCheckpointState(job, checkpoint.seq)?.workspaceUnavailable).toBe(true);
      }
      const history = store.eventsAfter(job, 0);
      await sandbox.closeSession?.(teamComputerKey(asker));
      requests.length = 0;
      const next = retry.say ? runner.say(asker, job, retry.ask) : runner.start(asker, { ...input, ask: retry.ask });
      expect(next.job).toBe(job);
      await runner.drain();
      if (retry.ask !== ask) {
        expect(store.getJob(next.job)?.state).toBe("failed");
        runner.start(asker, { ...input, ask: retry.ask });
        await runner.drain();
      }
      expect(store.eventsAfter(job, 0).slice(0, history.length)).toEqual(history);
      if (store.getJob(job)?.state === "done") {
        expect(store.getJob(job)?.conversationId).not.toBe(prior?.conversationId);
      }
    }
    return { task: store.getJob(job), events: store.eventsAfter(job, 0), requests };
  } finally {
    route.mockRestore();
    runner.dispose();
    await sandbox.dispose?.();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}

test("a premature Garden answer continues with tools until independent review and delivery, without inventing user input", async () => {
  const { requests, task, events } = await run([design, { text: "Private concept" }, early, deliver, review, { text: "Reviewed." }]);
  expect(
    task?.state,
    events
      .filter((e) => e.kind === "tool_result")
      .map((e) => e.data)
      .join("\n"),
  ).toBe("done");
  expect(task?.deliverables).toHaveLength(1);
  expect(requests.map((req) => req.slot)).toEqual(["assistant", "assistant", "assistant", "assistant", "vision", "assistant"]);
  expect(requests[3]?.messages.filter((m) => m.role === "user").map((m) => m.content)).toEqual([ask]);
  expect(requests[3]?.messages.some((m) => m.role === "system" && m.content.includes("no delivery receipt"))).toBe(true);
  expect(JSON.stringify(requests[3]?.messages)).not.toContain(early.text);
  expect(JSON.stringify(requests[4]?.messages)).not.toContain("no delivery receipt");
  expect(JSON.stringify(requests[5]?.messages)).not.toContain("no delivery receipt");
  expect(JSON.stringify(requests[4]?.messages)).not.toContain("Private concept");
  expect(events.filter((e) => e.kind === "user")).toHaveLength(1);
  expect(
    events
      .filter((e) => e.kind === "assistant")
      .map((e) => e.data)
      .join(""),
  ).not.toContain(early.text);
});

test("Garden stops after two unsuccessful tool continuations", async () => {
  const { requests, task } = await run([design, { text: "Private concept" }, early]);
  expect(task?.state).toBe("stopped");
  expect(task?.stopReason).toMatch(/reviewed delivery/);
  expect(requests).toHaveLength(5);
});

test("an ordinary model keeps its original Garden stop", async () => {
  const { requests, task } = await run([design, { text: "Private concept" }, early], false);
  expect(task?.state).toBe("stopped");
  expect(requests).toHaveLength(3);
});

test("a refusal without a design commission never triggers a private continuation", async () => {
  const { requests, task } = await run([deliver, early]);
  expect(task?.state).toBe("stopped");
  expect(requests).toHaveLength(2);
});

test("an output limit during a pending commission stops without continuing", async () => {
  const { requests, task } = await run([design, { text: "Private concept" }, { ...early, cut: true }]);
  expect(task?.state).toBe("stopped");
  expect(requests).toHaveLength(3);
});

test("a selected revision returned for changes continues into a fresh review and a single delivery", async () => {
  const reject = {
    text: JSON.stringify({ ...JSON.parse(review.text), composition: "retained", verdict: "fix", findings: "Footer wraps on mobile." }),
  };
  const { requests, task, events } = await run([deliver, reject, early, deliver, review, { text: "Revised." }], true, true);
  expect(task?.state, task?.stopReason).toBe("done");
  expect(task?.deliverables).toHaveLength(1);
  expect(events.filter((e) => e.kind === "user")).toHaveLength(1);
  expect(requests.map((req) => req.slot)).toEqual(["assistant", "vision", "assistant", "assistant", "vision", "assistant"]);
  expect(requests[3]?.messages.some((m) => m.role === "tool" && m.content.includes("Footer wraps on mobile."))).toBe(true);
  expect(requests[3]?.messages.some((m) => m.role === "system" && m.content.includes("no delivery receipt"))).toBe(true);
  expect(JSON.stringify(requests[4]?.messages)).not.toContain("Footer wraps on mobile.");
  expect(requests[4]?.messages[1]?.images).toHaveLength(2);
});

const interrupted = [design, { text: "Discarded composition" }, early, early, early];

test.each([false, true])("a repeated private Garden commission starts fresh from the original inputs (say=%s)", async (say) => {
  const read = call("read", { path: "inputs/bio.txt" });
  const { requests, task } = await run(
    [...interrupted, read, design, { text: "New design" }, deliver, review, { text: "Ready." }],
    true,
    false,
    { ask, say },
  );
  expect(task?.state, task?.error).toBe("done");
  expect(task?.deliverables).toHaveLength(1);
  expect(requests[0]?.messages.filter((m) => m.role === "user").map((m) => m.content)).toEqual([ask]);
  expect(requests[1]?.messages.some((m) => m.role === "tool" && m.content.includes("Verified work"))).toBe(true);
  expect(JSON.stringify(requests)).not.toContain("Discarded composition");
  expect(requests.find((req) => req.slot === "vision")?.messages[1]?.images).toHaveLength(2);
});

test.each([
  { privateModel: true, prompt: "Revise the previous layout" },
  { privateModel: false, prompt: ask },
])("a lost workspace still blocks $prompt with privateModel=$privateModel", async ({ privateModel, prompt }) => {
  const { requests, task } = await run([...interrupted], privateModel, false, { ask: prompt });
  expect(task).toMatchObject({ state: "failed", error: expect.stringMatching(/workspace/i) });
  expect(requests).toHaveLength(0);
});
