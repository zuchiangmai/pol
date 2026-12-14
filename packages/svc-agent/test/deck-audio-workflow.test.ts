import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { transcriptBytes } from "@pol/app-kit";
import { Storage } from "@pol/host";
import { CityServiceHub, KeyState, memoryQuota } from "@pol/svc-kit";
import { afterEach, expect, test } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { HostAttachmentStore, transcribeHostAudio } from "../src/deck-audio.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createPiVm } from "../src/testing.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";
import { SAMPLE_M4A, SAMPLE_PNG, utf8Bytes } from "./fixtures/event-media.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const CURATOR = "did:zu:cuuuuuuuuuuuuuuuuuuuuuuu";
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pol-deck-audio-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

test("HostAttachmentStore stages, copies, prunes, deletes, and blocks path escapes on disk and in memory", () => {
  const dir = makeTempDir();
  for (const store of [new HostAttachmentStore(dir), new HostAttachmentStore()]) {
    store.stageFiles("job_a", [
      { path: "inputs/deck.pptx", bytes: new Uint8Array([1, 2, 3]) },
      { path: "/workspace/inputs/audio.m4a", bytes: new Uint8Array([4, 5, 6, 7]) },
    ]);
    expect(store.listFiles("job_a")).toEqual(["inputs/audio.m4a", "inputs/deck.pptx"]);
    expect(store.readFile("job_a", "/workspace/inputs/deck.pptx")).toEqual(new Uint8Array([1, 2, 3]));
    expect(store.readFile("job_a", "audio.m4a")).toEqual(new Uint8Array([4, 5, 6, 7]));

    store.copyJobFiles("job_a", "job_b");
    expect(store.listFiles("job_b")).toEqual(["inputs/audio.m4a", "inputs/deck.pptx"]);

    store.stageFiles("job_c", [{ path: "inputs/c.txt", bytes: new Uint8Array([9]) }]);
    store.pruneOldJobs(2);
    expect(store.listFiles("job_a")).toEqual([]);
    expect(store.listFiles("job_b").length).toBe(2);
    expect(store.listFiles("job_c").length).toBe(1);

    store.deleteJob("job_b");
    expect(store.listFiles("job_b")).toEqual([]);
    expect(() => store.readFile("job_c", "../../etc/passwd")).toThrow(/escapes/);
  }
});

test("transcribeHostAudio parses subtitles with zero network calls and routes binary audio across OpenAI, Groq, and Soniox STT chains", async () => {
  const dir = makeTempDir();
  const attachments = new HostAttachmentStore(dir);
  const srtText = [
    "1",
    "00:00:02,000 --> 00:00:08,500",
    "Pipelined BFT commits blocks in two network hops.",
    "",
    "2",
    "00:01:05,000 --> 00:01:14,000",
    "Decoupling data availability saturates WAN links.",
  ].join("\n");
  const vttText = ["WEBVTT", "", "00:00.500 --> 00:06.000", "<v Speaker 1>Hardware provers cut proof latency below two seconds.</v>"].join(
    "\n",
  );
  const jsonBytes = transcriptBytes({
    segs: [
      { t: 4_000, d: 3_500, sp: "alice", text: "First recorded take segment." },
      { t: 12_000, d: 5_000, sp: "alice", text: "Second recorded take segment." },
    ],
  });

  attachments.stageFiles("job_sub", [
    { path: "inputs/talk.srt", bytes: utf8Bytes(srtText) },
    { path: "inputs/talk.vtt", bytes: utf8Bytes(vttText) },
    { path: "inputs/talk.json", bytes: jsonBytes },
  ]);

  const fromSrt = await transcribeHostAudio({ jobId: "job_sub", path: "inputs/talk.srt", attachments });
  expect(fromSrt.source).toBe("subtitle");
  expect(fromSrt.segments.length).toBe(2);
  expect(fromSrt.segments[0]?.startMs).toBe(2_000);
  expect(fromSrt.segments[1]?.timeLabel).toBe("01:05");

  const fromVtt = await transcribeHostAudio({ jobId: "job_sub", path: "inputs/talk.vtt", attachments });
  expect(fromVtt.segments[0]?.speaker).toBe("Speaker 1");
  expect(fromVtt.segments[0]?.text).toContain("Hardware provers");

  const fromJson = await transcribeHostAudio({ jobId: "job_sub", path: "inputs/talk.json", attachments });
  expect(fromJson.segments.length).toBe(2);
  expect(fromJson.segments[1]?.startMs).toBe(12_000);

  attachments.stageFiles("job_audio", [{ path: "inputs/session.m4a", bytes: SAMPLE_M4A }]);

  const sttHits: string[] = [];
  const fakeSttFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    sttHits.push(`${method} ${url}`);
    if (url === "https://api.soniox.com/v1/files" && method === "POST") {
      return new Response(JSON.stringify({ id: "file_sx_1" }), { status: 200 });
    }
    if (url === "https://api.soniox.com/v1/transcriptions" && method === "POST") {
      return new Response(JSON.stringify({ id: "tr_sx_1" }), { status: 200 });
    }
    if (url === "https://api.soniox.com/v1/transcriptions/tr_sx_1" && method === "GET") {
      return new Response(JSON.stringify({ id: "tr_sx_1", status: "completed" }), { status: 200 });
    }
    if (url === "https://api.soniox.com/v1/transcriptions/tr_sx_1/transcript" && method === "GET") {
      return new Response(
        JSON.stringify({
          tokens: [
            { text: "Pipelined ", start_ms: 1_000, end_ms: 1_500, speaker: "1" },
            { text: "quorums reach finality in 380ms.", start_ms: 1_500, end_ms: 4_200, speaker: "1" },
          ],
        }),
        { status: 200 },
      );
    }
    if (method === "DELETE") {
      return new Response("{}", { status: 200 });
    }
    if (url === "https://api.groq.com/openai/v1/audio/transcriptions") {
      return new Response(
        JSON.stringify({
          segments: [
            { start: 0.5, end: 5.2, text: "Groq Whisper segment one." },
            { start: 6.0, end: 11.4, text: "Groq Whisper segment two." },
          ],
        }),
        { status: 200 },
      );
    }
    if (url === "https://api.openai.com/v1/audio/transcriptions") {
      return new Response(JSON.stringify({ text: "OpenAI transcribed sentence one. OpenAI sentence two." }), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };

  const sonioxHub = new CityServiceHub({
    root: dir,
    city: CITY,
    env: { SONIOX_API_KEY: "sx-key" },
    fetcher: fakeSttFetch,
  });
  const sxRes = await transcribeHostAudio({
    jobId: "job_audio",
    path: "/workspace/inputs/session.m4a",
    attachments,
    hub: sonioxHub,
    sleep: async () => undefined,
  });
  expect(sxRes.source).toBe("soniox");
  expect(sxRes.segments[0]?.text).toContain("380ms");
  expect(sttHits).toContain("DELETE https://api.soniox.com/v1/files/file_sx_1");

  const groqDir = makeTempDir();
  const groqHub = new CityServiceHub({
    root: groqDir,
    city: CITY,
    env: { GROQ_API_KEY: "gq-key" },
    fetcher: fakeSttFetch,
  });
  groqHub.saveRoutes({
    ai: { main: { provider: "deepseek", model: "deepseek-chat" }, fallbacks: [] },
    art: { provider: "openrouter", model: "google/gemini-2.5-flash-image" },
    stt: { provider: "groq", model: "whisper-large-v3-turbo" },
    customProviders: [],
  });
  const gqRes = await transcribeHostAudio({ jobId: "job_audio", path: "inputs/session.m4a", attachments, hub: groqHub });
  expect(gqRes.source).toBe("groq");
  expect(gqRes.segments.length).toBe(2);
  expect(gqRes.segments[0]?.startMs).toBe(500);

  const oaDir = makeTempDir();
  const oaHub = new CityServiceHub({
    root: oaDir,
    city: CITY,
    env: { OPENAI_API_KEY: "oa-key" },
    fetcher: fakeSttFetch,
  });
  oaHub.saveRoutes({
    ai: { main: { provider: "openai", model: "gpt-4o" }, fallbacks: [] },
    art: { provider: "openai", model: "gpt-image-1" },
    stt: { provider: "openai", model: "gpt-4o-mini-transcribe" },
    customProviders: [],
  });
  const oaRes = await transcribeHostAudio({ jobId: "job_audio", path: "inputs/session.m4a", attachments, hub: oaHub });
  expect(oaRes.source).toBe("openai");
  expect(oaRes.segments.length).toBe(2);
});

test("deliver_draft promotion and bot handoff attachment forwarding", async () => {
  const dir = makeTempDir();
  const storage = new Storage(dir);
  const store = new AgentStore(agentDbPath(dir));
  const cfg = Config({});
  const vm = createPiVm(join(dir, "vms"));
  const sandbox = vm.sandbox();
  const quota = memoryQuota(() => 500_000);
  const { meter } = quota.register(agentMeter(cfg));
  const attachments = new HostAttachmentStore(dir);

  const tools = new ToolRegistry(
    createBuiltinTools({
      storage,
      store,
      attachments,
      getSandbox: () => sandbox,
      sandboxTimeoutMs: cfg.sandboxTimeoutMs,
    }),
    undefined,
    attachments,
  );

  let intakeCalls = 0;
  let editorCalls = 0;
  const { provider, runner, gate } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    storage,
    tools,
    attachments,
    keys: new KeyState("mock-key"),
    meter,
    completer: {
      provider: "Mock",
      model: "mock-1",
      chat: async (req) => {
        const sys = req.messages[0]?.content ?? "";
        if (sys.includes("Active Demos bot identifier: intake-bot.")) {
          intakeCalls += 1;
          if (intakeCalls === 1) {
            return {
              text: "",
              model: "mock-1",
              tokens: 50,
              cut: false,
              calls: [
                {
                  id: "call_handoff",
                  type: "function",
                  function: {
                    name: "handoff_to_bot",
                    arguments: JSON.stringify({
                      toBot: "editor-bot",
                      toRole: "editor",
                      summary: "Staged diagram ready",
                      ask: "Promote inputs/figure.png into post_article",
                      includeWorkspace: true,
                    }),
                  },
                },
              ],
            };
          }
          return { text: "Handed off.", model: "mock-1", tokens: 20, cut: false };
        }
        editorCalls += 1;
        if (editorCalls === 1) {
          expect(sys).toContain("/workspace/inputs/figure.png");
          return {
            text: "",
            model: "mock-1",
            tokens: 80,
            cut: false,
            calls: [
              {
                id: "call_deliver",
                type: "function",
                function: {
                  name: "deliver_draft",
                  arguments: JSON.stringify({
                    kind: "post_article",
                    title: "Promoted Draft",
                    summary: "Promoted staged PNG",
                    files: [{ path: "/workspace/inputs/figure.png", alt: "Architecture PNG" }],
                    body: {
                      title: "Promoted Draft",
                      lead: "Promotion verification.",
                      blocks: [
                        { kind: "heading", text: "01 Visuals" },
                        { kind: "image", mediaPath: "/workspace/inputs/figure.png", caption: "Promoted figure" },
                        { kind: "paragraph", text: "Body paragraph." },
                      ],
                    },
                  }),
                },
              },
            ],
          };
        }
        return { text: "Delivered.", model: "mock-1", tokens: 20, cut: false };
      },
    },
    getSandbox: () => sandbox,
    getPublicGateUrl: vm.getPublicGateUrl,
    is: () => true,
    now: () => 60_000,
  });
  vm.attach(gate);

  try {
    const first = await provider.call(
      "start",
      {
        bot: "intake-bot",
        ask: "Intake figure and hand off to editor-bot.",
        attachments: [{ name: "figure.png", mime: "image/png", base64: Buffer.from(SAMPLE_PNG).toString("base64") }],
      },
      { asker: CURATOR, to: CITY },
    );

    await runner.drain();
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 15));
      await runner.drain();
      const list = store.listJobsForOwner(CITY, CURATOR, 10, "editor-bot");
      if (list[0]?.state === "done" || list[0]?.state === "failed") break;
    }

    expect(String(first.job)).toBeTruthy();
    const editorJobs = store.listJobsForOwner(CITY, CURATOR, 10, "editor-bot");
    expect(editorJobs.length).toBe(1);
    expect(editorJobs[0]?.state).toBe("done");
    const dlv = editorJobs[0]?.deliverables[0];
    expect(dlv?.kind).toBe("post_article");
    expect(dlv?.blobs?.length).toBe(1);
    expect(dlv?.blobs?.[0]?.mime).toBe("image/png");
  } finally {
    runner.dispose();
    store.close();
    storage.close();
  }
});
