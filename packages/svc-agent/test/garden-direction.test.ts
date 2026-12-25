import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { KeyState, memoryQuota, REASONING_MODEL_MAX_TOKENS } from "@pol/svc-kit";
import { expect, onTestFinished, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { beginGardenTurn, type GardenTurn } from "../src/garden-direction.ts";
import type { AgentCompleter } from "../src/pi-models.ts";
import type { SandboxBackend } from "../src/sandbox.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createBuiltinTools, ToolRegistry, type ToolRunContext } from "../src/tools.ts";

const bytes = Buffer.from("<!doctype html><h1>This site</h1>");
const desktop = "data:image/jpeg;base64,/9j/AA==";
const mobile = "data:image/jpeg;base64,/9j/AQ==";
const pass = JSON.stringify({
  verdict: "pass",
  substitution: "Portrait silhouette doubles as the artist’s initial.",
  composition: "specific",
  scores: { identity: 23, art: 18, originality: 14, usability: 9, work: 9, contact: 9, delivery: 8 },
  desktop: "A photograph forms the title.",
  mobile: "The portrait and name interlock.",
  findings: "",
});

function setup(revision = false) {
  const garden: GardenTurn = { request: "Owner request", revision };
  let html = bytes;
  const capture = { desktop, mobile, hashes: [createHash("sha256").update(bytes).digest("hex")] };
  const backend: SandboxBackend = {
    name: "vm",
    async exec(req) {
      const data = req.code.includes("captureGarden")
        ? capture
        : req.code.includes("commission.md")
          ? { commission: "Independent commission", images: [] }
          : { b64: html.toString("base64") };
      return { stdout: JSON.stringify(data), stderr: "", exitCode: 0 };
    },
  };
  const tools = createBuiltinTools({ getSandbox: () => backend, sandboxTimeoutMs: 10000 });
  const tool = (name: string) => tools.find((t) => t.name === name)!;
  const onDeliverableAdded = vi.fn();
  const keepBlob = vi.fn(() => ({ cid: "cid", size: bytes.length }));
  const callModel = vi.fn<NonNullable<ToolRunContext["callModel"]>>();
  const ctx: ToolRunContext = {
    city: "city",
    asker: "self",
    jobId: "job",
    signal: new AbortController().signal,
    onDeliverableAdded,
    keepBlob,
    callModel,
    garden,
  };
  const request = {
    kind: "report",
    title: "Website",
    summary: "Author's sales pitch",
    body: { garden: true },
    files: [{ path: "out/index.html" }],
  };
  return {
    garden,
    ctx,
    capture,
    keepBlob,
    onDeliverableAdded,
    callModel,
    design: () => tool("garden_design").execute({ brief: "One person", materials: "Verified work" }, ctx),
    deliver: (gardenFocus?: string) => tool("deliver_draft").execute({ ...request, gardenFocus }, ctx),
    change: () => {
      html = Buffer.from("changed");
    },
    tool,
  };
}
function result(text: string) {
  return { text, model: "test", tokens: 42 };
}

test("Garden requires an isolated designer and returns a failed visual review to the builder before issuing any receipt", async () => {
  const s = setup();
  await expect(s.deliver()).rejects.toThrow("pol_garden_design");
  s.callModel.mockResolvedValueOnce(result("Unique designer rationale and <main>composition</main>"));
  await s.design();
  expect(s.garden.pending).toContain("reviewed delivery");
  const design = s.callModel.mock.calls[0]![0];
  expect(design.messages.map((m) => m.role)).toEqual(["system", "user"]);
  expect(design.messages[0]?.content).toContain("Independent commission");
  expect(design.messages[0]?.content).toContain("Public availability is not permission");
  expect(design.messages[0]?.content).toContain("selected work");
  expect(design.messages[1]?.content).toContain("Verified work");
  s.callModel.mockResolvedValueOnce(
    result(
      JSON.stringify({
        verdict: "pass",
        substitution: "The same grid fits any product.",
        composition: "interchangeable",
        desktop: "Generic layout",
        mobile: "The name is cut",
        findings: "Give the artist a distinctive opening.",
      }),
    ),
  );
  await expect(s.deliver()).rejects.toThrow("distinctive opening");
  expect(s.onDeliverableAdded).not.toHaveBeenCalled();
  expect(s.keepBlob).not.toHaveBeenCalled();
  const review = s.callModel.mock.calls[1]![0];
  expect(review.messages.map((m) => m.role)).toEqual(["system", "user"]);
  expect(review.messages[1]?.images).toEqual([desktop, mobile]);
  const reviewPrompt = review.messages[0]?.content;
  expect(reviewPrompt).toContain("unsolicited personal history");
  expect(reviewPrompt).toContain("Never require a portrait");
  expect(reviewPrompt).toContain("illustrated PDF");
  expect(reviewPrompt).toContain("substitution test");
  expect(reviewPrompt).toContain("past event row");
  expect(reviewPrompt).toContain("PDF viewer");
  expect(JSON.stringify(review)).not.toMatch(/sales pitch|designer rationale|doctype/);
  expect(review.slot).toBe("vision");
  s.callModel.mockResolvedValueOnce(result(pass));
  s.change();
  s.capture.hashes = [createHash("sha256").update("changed").digest("hex")];
  await expect(s.deliver()).resolves.toMatchObject({ ok: true });
  expect(s.onDeliverableAdded).toHaveBeenCalledTimes(1);
});
test("Garden focused revisions still require two rendered views and an explicit, evidenced verdict on exactly the delivered bytes", async () => {
  const s = setup(true);
  s.capture.mobile = "";
  await expect(s.deliver()).rejects.toThrow(/screenshot/);
  expect(s.callModel).not.toHaveBeenCalled();
  s.capture.mobile = mobile;
  s.callModel.mockResolvedValueOnce(result('{"verdict":"pass"}'));
  await expect(s.deliver()).rejects.toThrow(/review/i);
  const review = s.callModel.mock.calls[0]![0];
  expect(review.messages[1]?.content).toContain("Owner request");
  s.callModel.mockResolvedValueOnce(result(pass));
  s.change();
  await expect(s.deliver()).rejects.toThrow(/changed/);
  expect(s.onDeliverableAdded).not.toHaveBeenCalled();
  expect(s.keepBlob).not.toHaveBeenCalled();
});
test("a new Garden needs a complete, bounded independent assessment even when the reviewer writes pass", async () => {
  const approved = JSON.parse(pass);
  for (const [scores, expected] of [
    [{ ...approved.scores, identity: 22 }, /89.*90/],
    [{ ...approved.scores, contact: 11 }, /score/i],
    [{ ...approved.scores, work: -1 }, /score/i],
    [{ ...approved.scores, art: "20" }, /score/i],
    [undefined, /score/i],
  ] as const) {
    const s = setup();
    s.callModel.mockResolvedValueOnce(result("Original design"));
    await s.design();
    s.callModel.mockResolvedValueOnce(result(JSON.stringify({ ...approved, scores })));
    await expect(s.deliver()).rejects.toThrow(expected);
    expect(s.onDeliverableAdded).not.toHaveBeenCalled();
    expect(s.keepBlob).not.toHaveBeenCalled();
  }
});

test("no score overrides a wrong contact or an unapproved personal detail", async () => {
  const s = setup();
  s.callModel.mockResolvedValueOnce(result("Original design"));
  await s.design();
  s.callModel.mockResolvedValueOnce(result(JSON.stringify({ ...JSON.parse(pass), findings: "Wrong booking destination." })));
  await expect(s.deliver()).rejects.toThrow(/Wrong booking/);
  expect(s.onDeliverableAdded).not.toHaveBeenCalled();
});

test("unrelated reports never invoke Garden or a model", async () => {
  const s = setup();
  await expect(s.tool("deliver_draft").execute({ kind: "report", title: "Report", body: { text: "note" } }, s.ctx)).resolves.toMatchObject({
    ok: true,
  });
  expect(s.callModel).not.toHaveBeenCalled();
});

test("only the current selection can bypass commissioning a new design", () => {
  const both = ["/workspace/inputs/Selected-Garden.html", "/workspace/inputs/Selected-Garden.json"];
  expect(beginGardenTurn("Edit", both).revision).toBe(true);
  expect(beginGardenTurn("New creator").revision).toBe(false);
  expect(beginGardenTurn("New creator", both.slice(0, 1)).revision).toBe(false);
});
test("a reviewer cannot pass a new design as an existing edit, or reuse the same desktop screenshot twice", async () => {
  const s = setup();
  s.callModel.mockResolvedValueOnce(result("Opening design"));
  await s.design();
  s.capture.mobile = desktop;
  await expect(s.deliver()).rejects.toThrow(/screenshot/);
  s.capture.mobile = mobile;
  s.callModel.mockResolvedValueOnce(result(pass.replace("specific", "retained")));
  await expect(s.deliver()).rejects.toThrow(/unavailable/);
  expect(s.onDeliverableAdded).not.toHaveBeenCalled();
});
test("an accepted revision still needs a fresh review on subsequent delivery", async () => {
  const s = setup(true);
  s.callModel.mockResolvedValueOnce(result(pass.replace("specific", "retained")));
  await expect(s.deliver()).resolves.toMatchObject({ ok: true });
  expect(s.garden.pending).toBeUndefined();
  s.callModel.mockResolvedValueOnce(result(pass.replace('"pass"', '"fix"')));
  await expect(s.deliver()).rejects.toThrow(/Garden fix/);
  await expect(s.deliver()).rejects.toThrow(/Revise the rejected/);
  expect(s.callModel).toHaveBeenCalledTimes(2);
  expect(s.onDeliverableAdded).toHaveBeenCalledTimes(1);
});

test("bypassing the CLI manifest cannot attach private source notes or HTML pages", async () => {
  const s = setup(true);
  for (const name of ["sources.md", "draft.html", "metadata.json", ".hidden.jpg", "nested/index.html"]) {
    await expect(
      s
        .tool("deliver_draft")
        .execute(
          { kind: "report", title: "Site", body: { garden: true }, files: [{ path: "out/index.html" }, { path: "out/" + name }] },
          s.ctx,
        ),
    ).rejects.toThrow(/public assets/);
  }
  expect(s.callModel).not.toHaveBeenCalled();
  expect(s.keepBlob).not.toHaveBeenCalled();
});

test("a live site is reviewed and delivered as its four templates with their assets", async () => {
  const s = setup(true);
  const files = ["home.html", "post.html", "page.html", "tag.html", "cover.jpg"].map((name) => ({ path: "out/" + name }));
  s.capture.hashes = files.map(() => s.capture.hashes[0]!);
  s.callModel.mockResolvedValueOnce(result(pass));
  await expect(
    s.tool("deliver_draft").execute({ kind: "report", title: "Site", body: { garden: true }, files }, s.ctx),
  ).resolves.toMatchObject({ ok: true });
  expect(s.callModel.mock.calls[0]![0].messages[0]?.content).toContain('Rows titled "Sample"');
  expect(s.keepBlob).toHaveBeenCalledTimes(files.length);
});

test("a scoped review keeps both opening views and adds the real section in all three languages on each device", async () => {
  const s = setup(true);
  const details = Array.from({ length: 6 }, (_, i) => "data:image/jpeg;base64,/9j/AA" + i + "=");
  Object.assign(s.capture, { details });
  s.callModel.mockResolvedValueOnce(result(pass.replace("specific", "retained")));
  await expect(s.deliver(".recordings")).resolves.toMatchObject({ ok: true });
  const review = s.callModel.mock.calls[0]![0];
  expect(review.messages[1]?.images).toEqual([desktop, mobile, ...details]);
  expect(review.messages[0]?.content).toContain("English, Chinese, Thai");
  expect(JSON.stringify(review)).not.toMatch(/\.recordings|sales pitch/);
  expect(JSON.stringify(s.onDeliverableAdded.mock.calls)).not.toContain(".recordings");
});

test("a focus cannot inject a script or silently omit a requested device or language", async () => {
  const s = setup(true);
  for (const selector of ["*", ".other .note", "#a,#b", "script()", ""]) {
    await expect(s.deliver(selector)).rejects.toThrow(/gardenFocus/);
  }
  await expect(s.deliver("#notes")).rejects.toThrow(/section/i);
  Object.assign(s.capture, { details: [desktop, mobile, desktop, mobile, desktop, ""] });
  await expect(s.deliver("#notes")).rejects.toThrow(/section/i);
  expect(s.callModel).not.toHaveBeenCalled();
  expect(s.keepBlob).not.toHaveBeenCalled();
});

test("a missing view returns the reviewer's request and permits more evidence for the same bytes", async () => {
  const s = setup(true);
  s.callModel.mockResolvedValueOnce(result(JSON.stringify({ ...JSON.parse(pass), verdict: "unavailable", findings: "Show the chart." })));
  await expect(s.deliver()).rejects.toThrow(/Show the chart/);
  expect(s.keepBlob).not.toHaveBeenCalled();
  expect(s.garden.pending).toContain("gardenFocus");
  Object.assign(s.capture, { details: Array.from({ length: 6 }, (_, i) => "data:image/jpeg;base64,/9j/AA" + i + "=") });
  s.callModel.mockResolvedValueOnce(result(pass));
  await expect(s.deliver("#notes")).resolves.toMatchObject({ ok: true });
  expect(s.onDeliverableAdded).toHaveBeenCalledTimes(1);
});

test("multi-section commissions accumulate verified views for unchanged files and reset when files change", async () => {
  const s = setup();
  s.callModel.mockResolvedValueOnce(result("Original design"));
  await s.design();
  Object.assign(s.capture, { details: Array.from({ length: 6 }, (_, i) => "data:image/jpeg;base64,/9j/AA" + i + "=") });
  s.callModel.mockResolvedValueOnce(
    result(
      JSON.stringify({
        ...JSON.parse(pass),
        verdict: "fix",
        desktop: "Work study plate is clear in EN, ZH, TH.",
        mobile: "Mobile work plate stacks cleanly.",
        findings: "Show the events section next.",
      }),
    ),
  );
  await expect(s.deliver("#work")).rejects.toThrow(/Show the events section/);
  await expect(s.deliver("#work")).rejects.toThrow(/Revise the rejected/);

  s.callModel.mockResolvedValueOnce(
    result(
      JSON.stringify({
        ...JSON.parse(pass),
        verdict: "fix",
        desktop: "Events rows list verified dates.",
        mobile: "Mobile events stack cleanly.",
        findings: "Show the closing contact section.",
      }),
    ),
  );
  await expect(s.deliver("#events")).rejects.toThrow(/closing contact/);
  const secondReview = s.callModel.mock.calls[2]![0];
  expect(secondReview.messages[0]?.content).toContain("Verified view 1");
  expect(secondReview.messages[0]?.content).toContain("Work study plate is clear");
  expect(JSON.stringify(secondReview)).not.toContain("#work");

  s.change();
  s.capture.hashes = [createHash("sha256").update("changed").digest("hex")];
  s.callModel.mockResolvedValueOnce(result(pass));
  await expect(s.deliver("#contact")).resolves.toMatchObject({ ok: true });
  const thirdReview = s.callModel.mock.calls[3]![0];
  expect(thirdReview.messages[0]?.content).not.toContain("Verified view 1");
  expect(s.onDeliverableAdded).toHaveBeenCalledTimes(1);
});

test("missing garden app grant directs the assistant to pol_ask_owner instead of blaming image review", async () => {
  const s = setup();
  const withoutGarden: ToolRunContext = {
    city: s.ctx.city,
    asker: s.ctx.asker,
    jobId: s.ctx.jobId,
    signal: s.ctx.signal,
    onDeliverableAdded: s.onDeliverableAdded,
    keepBlob: s.keepBlob,
    callModel: s.callModel,
    allowedPlugins: ["events", "who"],
  };
  await expect(s.tool("garden_design").execute({ brief: "One person", materials: "Verified work" }, withoutGarden)).rejects.toThrow(
    'Garden is not in Granted apps. Call pol_ask_owner with waitForApps ["garden"] first.',
  );
  await expect(
    s.tool("deliver_draft").execute(
      {
        kind: "report",
        title: "Website",
        summary: "Site",
        body: { garden: true },
        files: [{ path: "out/index.html" }],
      },
      withoutGarden,
    ),
  ).rejects.toThrow('Garden is not in Granted apps. Call pol_ask_owner with waitForApps ["garden"] first.');

  const withoutModel: ToolRunContext = {
    city: s.ctx.city,
    asker: s.ctx.asker,
    jobId: s.ctx.jobId,
    signal: s.ctx.signal,
    onDeliverableAdded: s.onDeliverableAdded,
    keepBlob: s.keepBlob,
    garden: s.garden,
    allowedPlugins: ["garden"],
  };
  await expect(
    s.tool("deliver_draft").execute(
      {
        kind: "report",
        title: "Website",
        summary: "Site",
        body: { garden: true },
        files: [{ path: "out/index.html" }],
      },
      withoutModel,
    ),
  ).rejects.toThrow("Garden requires a connected assistant with image review.");

  const blockedByEmbassy: ToolRunContext = {
    ...withoutGarden,
    cityPlugins: ["events", "who"],
  };
  await expect(s.tool("garden_design").execute({ brief: "One person", materials: "Verified work" }, blockedByEmbassy)).rejects.toThrow(
    "Garden is disabled for assistants in Embassy.",
  );
  await expect(
    s.tool("deliver_draft").execute(
      {
        kind: "report",
        title: "Website",
        summary: "Site",
        body: { garden: true },
        files: [{ path: "out/index.html" }],
      },
      blockedByEmbassy,
    ),
  ).rejects.toThrow("Garden is disabled for assistants in Embassy.");
});

test("gardenDesign and reviewGarden request 32768 reasoning budget directly and end-to-end through AgentRunner", async () => {
  const s = setup();
  s.callModel.mockResolvedValueOnce(result("<main>Designed opening</main>"));
  await s.design();
  expect(s.callModel.mock.calls[0]?.[0]).toMatchObject({
    think: true,
    maxTokens: REASONING_MODEL_MAX_TOKENS,
  });

  s.callModel.mockResolvedValueOnce(result(pass));
  await expect(s.deliver()).resolves.toMatchObject({ ok: true });
  expect(s.callModel.mock.calls[1]?.[0]).toMatchObject({
    slot: "vision",
    think: true,
    maxTokens: REASONING_MODEL_MAX_TOKENS,
  });

  const dir = mkdtempSync(join(tmpdir(), "pol-garden-32k-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const city = "did:zu:cccccccccccccccccccccccc";
  const owner = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
  const cfg = Config({});
  const store = await AgentStore.open(agentDbPath(dir));
  onTestFinished(() => store.close());
  const keys = new KeyState("sk-test");
  const { meter } = memoryQuota(() => 10_000).register(agentMeter(cfg));

  const capture = { desktop, mobile, hashes: [createHash("sha256").update(bytes).digest("hex")] };
  const backend: SandboxBackend = {
    name: "vm",
    async exec(req) {
      const data = req.code.includes("captureGarden")
        ? capture
        : req.code.includes("commission.md")
          ? { commission: "Independent commission", images: [] }
          : { b64: bytes.toString("base64") };
      return { stdout: JSON.stringify(data), stderr: "", exitCode: 0 };
    },
    async exportWorkspace() {
      return new Uint8Array(zstdCompressSync(Buffer.alloc(1024)));
    },
    async importWorkspace() {},
  };
  const fakeKeepBlob = () => ({ cid: "bafkreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", size: bytes.length });
  const tools = new ToolRegistry(
    createBuiltinTools({ store, keepBlob: fakeKeepBlob, getSandbox: () => backend, sandboxTimeoutMs: cfg.sandboxTimeoutMs }),
  );
  const isolatedBudgets: Array<{ readonly slot: string; readonly think: boolean; readonly maxTokens: number }> = [];
  let mainTurnStep = 0;
  const completer: AgentCompleter = {
    provider: "DeepSeek",
    model: "deepseek-flash",
    async chat(req) {
      const sys = req.messages.find((m) => m.role === "system")?.content ?? "";
      if (sys.includes("commissioned designer")) {
        isolatedBudgets.push({ slot: req.slot, think: req.think, maxTokens: req.maxTokens });
        return { text: "<main>Original composition</main>", model: "deepseek-flash", tokens: 120, cut: false };
      }
      if (sys.includes("independent art director")) {
        isolatedBudgets.push({ slot: req.slot, think: req.think, maxTokens: req.maxTokens });
        return { text: pass, model: "deepseek-flash", tokens: 140, cut: false };
      }
      mainTurnStep += 1;
      if (mainTurnStep === 1) {
        return {
          text: "",
          model: "deepseek-flash",
          tokens: 30,
          cut: false,
          calls: [
            {
              id: "call_design",
              type: "function",
              function: {
                name: "pol_garden_design",
                arguments: JSON.stringify({ brief: "Personal creator homepage", materials: "Verified essays" }),
              },
            },
          ],
        };
      }
      if (mainTurnStep === 2) {
        return {
          text: "",
          model: "deepseek-flash",
          tokens: 30,
          cut: false,
          calls: [
            {
              id: "call_deliver",
              type: "function",
              function: {
                name: "pol_deliver_draft",
                arguments: JSON.stringify({
                  kind: "report",
                  title: "Creator Site",
                  summary: "Reviewed Garden site",
                  body: { garden: true },
                  files: [{ path: "out/index.html" }],
                }),
              },
            },
          ],
        };
      }
      return { text: "Your Garden website draft is ready for review.", model: "deepseek-flash", tokens: 20, cut: false };
    },
  };

  const { provider, runner } = agentProvider({
    config: cfg,
    city,
    store,
    tools,
    keys,
    completer,
    meter,
    keepBlob: fakeKeepBlob,
    getSandbox: () => backend,
    is: () => true,
  });
  onTestFinished(() => runner.dispose());

  const started = await provider.call(
    "start",
    { bot: "studio", plugins: ["garden"], ask: "Create my Garden site." },
    { asker: owner, to: city },
  );
  await runner.drain();
  expect(store.getJob(String(started.job))?.state).toBe("done");
  expect(isolatedBudgets).toEqual([
    { slot: "assistant", think: true, maxTokens: 32_768 },
    { slot: "vision", think: true, maxTokens: 32_768 },
  ]);
});

test("PolGardenDoc survives interrupted turns for direct follow-up delivery, clears after delivery, and rewinds on checkpoint restore", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-garden-doc-durable-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const city = "did:zu:cccccccccccccccccccccccc";
  const owner = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
  const cfg = Config({});
  const store = await AgentStore.open(agentDbPath(dir));
  onTestFinished(() => store.close());
  const keys = new KeyState("sk-test");
  const { meter } = memoryQuota(() => 20_000).register(agentMeter(cfg));

  const capture = { desktop, mobile, hashes: [createHash("sha256").update(bytes).digest("hex")] };
  const backend: SandboxBackend = {
    name: "vm",
    async exec(req) {
      const data = req.code.includes("captureGarden")
        ? capture
        : req.code.includes("commission.md")
          ? { commission: "Independent commission", images: [] }
          : { b64: bytes.toString("base64") };
      return { stdout: JSON.stringify(data), stderr: "", exitCode: 0 };
    },
    async exportWorkspace() {
      return new Uint8Array(zstdCompressSync(Buffer.alloc(1024)));
    },
    async importWorkspace() {},
  };
  const fakeKeepBlob = () => ({ cid: "bafkreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", size: bytes.length });
  const tools = new ToolRegistry(
    createBuiltinTools({ store, keepBlob: fakeKeepBlob, getSandbox: () => backend, sandboxTimeoutMs: cfg.sandboxTimeoutMs }),
  );
  const directorPrompts: string[] = [];
  let phase: "turn1" | "turn2" | "turn3" | "restored" = "turn1";
  let stepInPhase = 0;

  const deliverCall = (id: string) => ({
    id,
    type: "function" as const,
    function: {
      name: "pol_deliver_draft",
      arguments: JSON.stringify({
        kind: "report",
        title: "Creator Site",
        summary: "Reviewed Garden site",
        body: { garden: true },
        files: [{ path: "out/index.html" }],
      }),
    },
  });

  const completer: AgentCompleter = {
    provider: "DeepSeek",
    model: "deepseek-flash",
    async chat(req) {
      const sys = req.messages.find((m) => m.role === "system")?.content ?? "";
      if (sys.includes("commissioned designer")) {
        return { text: "<main>Durable commissioned composition</main>", model: "deepseek-flash", tokens: 80, cut: false };
      }
      if (sys.includes("independent art director")) {
        directorPrompts.push(JSON.stringify(req.messages));
        return { text: pass, model: "deepseek-flash", tokens: 90, cut: false };
      }
      stepInPhase += 1;
      if (phase === "turn1") {
        if (stepInPhase === 1) {
          return {
            text: "",
            model: "deepseek-flash",
            tokens: 25,
            cut: false,
            calls: [
              {
                id: "turn1_design",
                type: "function",
                function: {
                  name: "pol_garden_design",
                  arguments: JSON.stringify({ brief: "Durable creator homepage", materials: "Verified essays and talks" }),
                },
              },
            ],
          };
        }
        return {
          text: "",
          model: "deepseek-flash",
          tokens: 25,
          cut: false,
          calls: [
            {
              id: "turn1_plan",
              type: "function",
              function: {
                name: "pol_update_plan",
                arguments: JSON.stringify({ steps: [{ title: "Built index.html", status: "done" }] }),
              },
            },
          ],
        };
      }
      if (phase === "turn2") {
        if (stepInPhase === 1) {
          return { text: "", model: "deepseek-flash", tokens: 25, cut: false, calls: [deliverCall("turn2_deliver")] };
        }
        return { text: "Submitted your Garden draft.", model: "deepseek-flash", tokens: 20, cut: false };
      }
      if (phase === "turn3") {
        if (stepInPhase === 1) {
          return { text: "", model: "deepseek-flash", tokens: 25, cut: false, calls: [deliverCall("turn3_deliver_without_commission")] };
        }
        const lastToolMsg = [...req.messages].reverse().find((m) => m.role === "tool")?.content ?? "";
        return { text: `Blocked as expected: ${lastToolMsg}`, model: "deepseek-flash", tokens: 20, cut: false };
      }
      if (stepInPhase === 1) {
        return { text: "", model: "deepseek-flash", tokens: 25, cut: false, calls: [deliverCall("restored_deliver")] };
      }
      return { text: "Delivered from rewound checkpoint.", model: "deepseek-flash", tokens: 20, cut: false };
    },
  };

  const { provider, runner } = agentProvider({
    config: cfg,
    city,
    store,
    tools,
    keys,
    completer,
    meter,
    keepBlob: fakeKeepBlob,
    getSandbox: () => backend,
    is: () => true,
  });
  onTestFinished(() => runner.dispose());
  const callCtx = { asker: owner, to: city };

  const started = await provider.call(
    "start",
    { bot: "studio", continueBot: true, plugins: ["garden"], maxSteps: 2, ask: "Design and build my Garden site." },
    callCtx,
  );
  const job = String(started.job);
  await runner.drain();

  const afterTurn1 = store.getJob(job);
  expect(afterTurn1?.state).toBe("stopped");
  expect(afterTurn1?.stopReason).toBe("step limit reached");
  expect(afterTurn1?.deliverables).toHaveLength(0);
  const preDeliverySeq = afterTurn1?.checkpoints.at(-1)?.seq;
  expect(preDeliverySeq).toBeDefined();

  phase = "turn2";
  stepInPhase = 0;
  store.updateJob(job, { maxSteps: 6, updatedAt: Date.now() });
  await provider.call("say", { job, text: "再提交一次" }, callCtx);
  await runner.drain();

  const afterTurn2 = store.getJob(job);
  expect(afterTurn2?.state).toBe("done");
  expect(afterTurn2?.deliverables).toHaveLength(1);
  expect(afterTurn2?.deliverables[0]?.title).toBe("Creator Site");
  expect(directorPrompts[0]).toContain("Durable creator homepage");
  expect(directorPrompts[0]).toContain("Verified essays and talks");

  phase = "turn3";
  stepInPhase = 0;
  await provider.call("say", { job, text: "Submit once more without commissioning" }, callCtx);
  await runner.drain();

  const afterTurn3 = store.getJob(job);
  expect(afterTurn3?.state).toBe("stopped");
  expect(afterTurn3?.deliverables).toHaveLength(1);
  expect(afterTurn3?.stopReason).toBe("The website has not passed visual review and was not delivered.");
  expect(stepInPhase).toBe(5);
  expect(JSON.stringify((await provider.call("view", { job }, callCtx)).entries)).toContain(
    "Call pol_garden_design with the brief and verified materials",
  );

  phase = "restored";
  stepInPhase = 0;
  await provider.call("restore", { job, seq: preDeliverySeq!, ask: "再提交一次" }, callCtx);
  await runner.drain();

  const afterRestoreView = await provider.call("view", { job }, callCtx);
  expect(afterRestoreView.meta.state).toBe("done");
  expect(afterRestoreView.deliverables).toHaveLength(1);
  expect(afterRestoreView.meta.text).toBe("Delivered from rewound checkpoint.");
  expect(directorPrompts).toHaveLength(2);
  expect(directorPrompts[1]).toContain("Durable creator homepage");
});
