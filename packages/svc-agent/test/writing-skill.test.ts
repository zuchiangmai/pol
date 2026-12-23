import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { buildBotMemoryFiles } from "../src/bot-skills.ts";
import { articleDirections, editorialSkills } from "../src/editorial-skills.ts";
import { recapBrief } from "../src/job-instructions.ts";
import { buildSystemPrompt } from "../src/roles.ts";
import { AgentStore } from "../src/store.ts";

const scope = { city: "test", owner: "owner", bot: "bot", project: "" };

describe("writing skill", () => {
  test("ordinary chat offers on-demand writing without embedding a Post workflow", () => {
    const prompt = buildSystemPrompt({ bot: "assistant" });
    expect(prompt).toContain("writing/SKILL.md");
    expect(prompt).not.toContain("draft {brief");
    const { files } = buildBotMemoryFiles("", editorialSkills);
    const doc = files.find((f) => f.path.endsWith("/writing/SKILL.md"));
    expect(Buffer.from(doc?.bytes ?? []).toString()).toContain("post-distribution");
  });

  test("city and personal assistants route to the single press skill packed from .agents/skills/press", () => {
    const cityPrompt = buildSystemPrompt();
    expect(cityPrompt).toContain("/opt/pol-agent/skills/press/SKILL.md");
    expect(cityPrompt).not.toContain("illustrated-article");
    expect(cityPrompt).not.toContain("illustrated-writing");
    const cwd = mkdtempSync(join(tmpdir(), "pol-writing-kit-"));
    try {
      execFileSync(process.execPath, [join(import.meta.dirname, "../../../deploy/agent-vm/pack-skills.mjs"), "skills"], {
        cwd,
        stdio: "pipe",
      });
      const repoRoot = join(import.meta.dirname, "../../..");
      const packed = (name: string) => readFileSync(join(cwd, "skills/press", name), "utf8");
      const entry = packed("SKILL.md");
      expect(existsSync(join(cwd, "skills/archive-manuscript"))).toBe(false);
      for (const source of ["event-recap", "recording-materials", "garden-creator-site"]) {
        const route = readFileSync(join(cwd, "skills", source, "SKILL.md"), "utf8");
        expect(route).not.toMatch(/optional (?:named )?human .Editor/);
        expect(route).toContain("contributor");
      }
      for (const [operation, expected] of [
        ["Write or recreate", ["source", "angle", "write", "headline", "deai", "verify"]],
        ["Revise supplied prose", ["deai", "verify"]],
        ["Review", ["deai", "verify"]],
        ["Translate", ["translate", "deai", "verify"]],
      ] as const) {
        const line = entry.split("\n").find((row) => row.startsWith("| " + operation + " |"));
        const links = [...(line ?? "").matchAll(/\(actions\/press-([a-z]+)\/SKILL\.md\)/g)].map((m) => m[1]);
        expect(links.slice(0, expected.length)).toEqual(expected);
      }
      const edit = packed("actions/press-deai/SKILL.md");
      expect(entry).toContain("(actions/press-voice/SKILL.md)");
      expect(packed("actions/press-voice/SKILL.md")).toContain("voices/notebooks.md");
      expect(edit).toContain("../press-headline/SKILL.md");
      expect(packed("actions/press-angle/SKILL.md")).toContain("../press-headline/SKILL.md");
      expect(packed("actions/press-angle/SKILL.md")).toContain("scripts/angles.py");
      expect(edit).toContain("discourse-pass.md");
      expect(edit).toContain("languages/zh.md");
      expect(edit).toContain("style-pass.md");
      expect(edit).toContain("scan_tells.py --strict");
      expect(packed("actions/press-verify/SKILL.md")).toContain("check.py");
      expect(packed("actions/press-source/SKILL.md")).toContain("contributor");
      expect(packed("references/domains/talk.md")).not.toMatch(/introduce .*? in the lead/i);
      expect(existsSync(join(cwd, "skills/illustrated-article"))).toBe(false);
      expect(existsSync(join(cwd, "skills/illustrated-writing"))).toBe(false);
      expect(existsSync(join(cwd, "skills/sepia"))).toBe(false);
      for (const rel of [
        "press/SKILL.md",
        "press/actions/press-source/SKILL.md",
        "press/actions/press-angle/SKILL.md",
        "press/actions/press-voice/SKILL.md",
        "press/actions/press-headline/SKILL.md",
        "press/references/voices/notebooks.md",
        "press/references/domains/experiment-notes.md",
        "press/actions/press-write/SKILL.md",
        "press/actions/press-deai/SKILL.md",
        "press/actions/press-verify/SKILL.md",
        "press/actions/press-translate/SKILL.md",
        "press/references/domains/talk.md",
        "press/references/domains/empirical.md",
        "press/references/languages/zh.md",
        "press/scripts/scan_tells.py",
        "press/scripts/angles.py",
      ]) {
        expect(readFileSync(join(cwd, "skills", rel), "utf8")).toBe(readFileSync(join(repoRoot, ".agents/skills", rel), "utf8"));
      }
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("changes every plan's position and hands the writer only the agreed evidence without the proposed title", () => {
    const cwd = mkdtempSync(join(tmpdir(), "press-plans-"));
    const script = join(import.meta.dirname, "../../../.agents/skills/press/scripts/angles.py");
    function run(action: string, ...inputs: unknown[]) {
      const paths = inputs.map((data, i) => {
        const path = join(cwd, i + ".json");
        writeFileSync(path, JSON.stringify(data));
        return path;
      });
      return JSON.parse(execFileSync("python3", ["-B", script, action, ...paths], { cwd, encoding: "utf8", stdio: "pipe" }));
    }
    const brief = { brief: "An essay", evidence: { E1: ["a", "x"], E2: ["b", "y"], E3: ["c", "z"] } };
    const plans = Object.keys(brief.evidence).map((id) => ({
      title: "Title " + id,
      opening: id,
      moves: id,
      ending: id,
      risk: id,
      refs: [id],
    }));
    const votes = (...picks: number[]) => picks.map((pick) => ({ pick, why: "private" }));
    try {
      expect(new Set(run("pitches", brief)).size).toBe(3);
      const orders = run("ballots", brief, plans).map((task: string) => JSON.parse(task.split("\n").at(-1) ?? "").plans);
      expect(orders).toEqual([plans, [plans[2], plans[0], plans[1]]]);
      expect(run("pick", brief, plans, votes(2, 3))).toEqual({
        brief: brief.brief,
        plan: { opening: "E2", moves: "E2", ending: "E2", risk: "E2", refs: ["E2"] },
        evidence: { E2: ["b", "y"] },
      });
      expect(run("pick", brief, plans, votes(2, 2))).toBeNull();
      expect(run("pick", brief, plans, votes(0, 0))).toBeNull();
      expect(() => run("ballots", brief, [plans[0], { ...plans[1], refs: ["E4"] }])).toThrow();
      expect(() => run("pitches", { ...brief, brief: "x".repeat(6001) })).toThrow();
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("applies confirmed article openings and requested styles per bot without leaking across bots", async () => {
    const store = await AgentStore.open(":memory:");
    try {
      store.saveMemory({
        city: scope.city,
        owner: scope.owner,
        bot: scope.bot,
        origin: "owner",
        kind: "article",
        topic: "Article opening",
        text: "Open with a question.",
        now: 1,
      });
      store.saveMemory({
        city: scope.city,
        owner: scope.owner,
        bot: scope.bot,
        origin: "owner",
        kind: "profile",
        topic: "Goals",
        text: "Private goal.",
        now: 2,
      });
      const prefs = articleDirections(store.listMemories(scope.city, scope.owner, scope.bot), ["headings"]);
      expect(prefs).toContain("a question");
      expect(prefs).toContain("headings");
      expect(prefs).not.toContain("Private goal");
      expect(articleDirections(store.listMemories(scope.city, scope.owner, "someone"))).toBe("");
    } finally {
      await store.close();
    }
  });
});

const event = { id: "source", event: "talk", from: [], pictures: [] };

test("the staged writing router leads to practitioner Recaps and Articles without bloating ordinary chat", () => {
  const { files } = buildBotMemoryFiles("", editorialSkills);
  function read(slug: string) {
    const file = files.find((f) => f.path === `.pol/bot-skills/${slug}/SKILL.md`);
    if (!file) throw new Error(`Missing skill: ${slug}`);
    return Buffer.from(file.bytes).toString();
  }
  const prompt = buildSystemPrompt({ bot: "assistant", plugins: ["archive"] });
  expect(prompt).toContain("bot-skills/writing/SKILL.md");
  expect(prompt).not.toContain("Make the phenomenon");
  for (const slug of ["writing", "event-recap"]) {
    expect(read(slug)).toContain("../press/SKILL.md");
  }
  const article = read("press");
  expect(article).toContain("/opt/pol-agent/skills/press/SKILL.md");
  expect(article).not.toMatch(/pol_event_materials|Make the phenomenon|optional human Editor/);
  expect(read("editorial-review")).toContain("/opt/pol-agent/skills/press/SKILL.md");
  expect(read("event-recap")).not.toMatch(/Keep all substantive|1-4 sharp/);
  expect(read("event-recap")).toContain("Replay");
  expect(read("event-recap")).toContain("Recap");
});

test.each([
  { source: event, language: undefined },
  { source: { ...event, reviewOnly: true }, language: undefined },
  { source: { ...event, audio: "speech", reviewOnly: true }, language: "en" },
  { source: { ...event, reviewOnly: true }, language: "zh-Hans" },
])("staged drafts apply the unified practitioner style to $language", ({ source, language }) => {
  const brief = recapBrief(source, language, "new transcript");
  expect(brief.split("/opt/pol-agent/skills/press/SKILL.md")).toHaveLength(2);
  expect(brief).not.toMatch(/\.\.\/|Make the phenomenon|editorial-review\/SKILL|SLOPSHAPE/);
  expect(brief).toContain("article brief");
  expect(brief).toContain("body.subtitle");
  expect(brief).toContain("body.speakers");
  expect(brief).toContain("blocks[].alt");
  expect(brief).toContain("160 characters");
  expect(brief).toContain("body.lead");
  expect(brief).toContain("resubmit");
  expect(brief).toContain("without a caption for room photos");
  expect(brief).toContain("Never generate");
  expect(brief).toContain("new transcript");
  expect(brief).not.toMatch(
    /Edited Article|Slide transcript|Keep all substantive|1-4 sharp|pol_event_materials|\.\.\/event-recap|colon-free title/,
  );
  expect(brief).toContain(language ? `in ${language} for the owner's private Post` : "bilingual editions");
});

test("a parent sees only its own current Recap jobs, never private drafts from another chat", async () => {
  const store = await AgentStore.open(":memory:");
  try {
    const base = { city: "city", asker: "person", owner: "person", bot: "author", ask: "A talk", slot: "0", think: false, now: 1 };
    const parent = store.createJob({ ...base, plugins: ["archive", "post"] }).job;
    const make = (parentJob: string, bot = base.bot, owner = base.owner) => {
      const { job } = store.createJob({ ...base, owner, asker: owner, bot, role: "editor", profile: "writing" });
      store.appendEvent(
        job.id,
        "routine",
        { parentJob, manual: true, article: { language: "en", subtitleLanguages: [] }, recap: { id: "b".repeat(32) } },
        2,
      );
      return job.id;
    };
    const job = make(parent.id);
    for (let i = 0; i < 33; i++) store.updateJob(make("other"), { updatedAt: 100 + i });
    make(parent.id, "another");
    make(parent.id, "author", "elsewhere");
    store.finishJob(job, { state: "failed", error: "private details", word: "busy", kind: "provider" }, 3);
    expect(store.recapsForChat(parent)).toEqual([{ job, state: "failed", stepCount: 0, articleCount: 0 }]);
    expect(store.recapsForChat({ ...parent, plugins: ["post"] })).toEqual([]);
    expect(store.recapsForChat({ ...parent, holder: "delegate" })).toEqual([]);
    const trigger = { parentJob: parent.id, manual: true, article: { language: "en", subtitleLanguages: [] } };
    store.updateJob(job, { state: "queued", updatedAt: 4 });
    store.appendEvent(job, "routine", { ...trigger, waitingFor: { event: "test", status: "missing_recording" } }, 5);
    expect(store.recapsForChat(parent, job)).toEqual([
      { job, state: "queued", stepCount: 0, articleCount: 0, waitingFor: "missing_recording" },
    ]);
    const prompt = buildSystemPrompt({ recapJobs: JSON.stringify(store.recapsForChat(parent)) });
    expect(prompt).toMatch(/waitingFor.*end the turn.*resumes automatically/i);
    expect(prompt).toMatch(/never poll/i);
    store.appendEvent(job, "routine", { ...trigger, recap: { id: "c".repeat(32) } }, 6);
    expect(store.recapsForChat(parent, job)[0]).not.toHaveProperty("waitingFor");
    store.updateJob(job, { state: "running", updatedAt: 7 });
    expect(store.recapsForChat(parent)).toMatchObject([{ job, state: "running" }]);
  } finally {
    await store.close();
  }
});
