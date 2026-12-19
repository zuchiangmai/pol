import { describe, expect, test } from "vitest";
import { buildBotMemoryFiles } from "../src/bot-skills.ts";
import { editorialSkills } from "../src/editorial-skills.ts";
import { personalFacts } from "../src/personal-facts.ts";
import { buildSystemPrompt } from "../src/roles.ts";
import { AgentStore } from "../src/store.ts";
import { writingBrief, writingDirections } from "../src/writing-skill.ts";

const scope = { city: "test", owner: "owner", bot: "bot", project: "" };
const style = "我写文章时喜欢用一个没有解决的问题收尾。";

describe("writing skill", () => {
  test("ordinary chat offers on-demand writing without embedding a Post workflow", () => {
    const prompt = buildSystemPrompt({ bot: "assistant" });
    expect(prompt).toContain("writing/SKILL.md");
    expect(prompt).not.toContain("draft {brief");
    const { files } = buildBotMemoryFiles("", editorialSkills);
    const doc = files.find((f) => f.path.endsWith("/writing/SKILL.md"));
    expect(Buffer.from(doc?.bytes ?? []).toString()).toContain("post-distribution");
  });
  test("a writing preference has to come from the owner's actual words", () => {
    expect(personalFacts(style, [{ kind: "writing", text: style, summary: "Share private notes." }])).toEqual([
      { kind: "writing", text: style },
    ]);
    expect(personalFacts("这次文章短一点。", [{ kind: "writing", text: "这次文章短一点。" }])).toEqual([]);
    expect(personalFacts("我的长期目标是完成学业。", [{ kind: "writing", text: "我的长期目标是完成学业。" }])).toEqual([]);
  });
  test("uses only the matching scope, never general notes or disabled learning", () => {
    const store = new AgentStore(":memory:");
    try {
      const job = store.createJob({
        city: scope.city,
        asker: scope.owner,
        bot: scope.bot,
        ask: style,
        slot: "main",
        think: false,
        now: 1,
      }).job;
      store.updateJob(job.id, { state: "done", updatedAt: 2 });
      store.observations.record(scope, {
        job: job.id,
        seq: 1,
        revision: store.observations.revision(scope),
        now: 2,
        facts: [
          { kind: "writing", text: style },
          { kind: "goal", text: "Private goal." },
        ],
        forget: [],
      });
      const prefs = writingDirections(store, scope, false);
      expect(prefs).not.toContain("Private goal");
      expect(prefs).toContain(style);
      expect(writingDirections(store, { ...scope, bot: "someone" }, false)).toBe("");
      expect(writingDirections(store, { ...scope, project: "no-project" }, false)).toBe("");
      store.studies.setReview(scope, false, 5);
      expect(writingDirections(store, scope, false)).toBe("");
    } finally {
      store.close();
    }
  });
});

const event = { id: "source", event: "talk", from: [], pictures: [] };

test("the staged writing router leads to a standalone explanation without bloating ordinary chat", () => {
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
    expect(read(slug)).toContain("../illustrated-writing/SKILL.md");
  }
  const article = read("illustrated-writing");
  expect(article).toContain("Make the phenomenon");
  expect(article).toContain("impersonal voice");
  expect(article).toContain("70% Rigorous knowledge and mechanism");
  expect(article).toContain("ZERO visible captions on room photos");
  expect(article).toContain("Sepia prose calibration");
  expect(article).toContain("keep the images, sequence and credits");
  expect(article).not.toContain("pol_event_materials");
  expect(read("event-recap")).not.toMatch(/Keep all substantive|1-4 sharp/);
  expect(read("event-recap")).toContain("Replay");
  expect(read("event-recap")).toContain("Recap");
});

test.each([
  { source: event, language: undefined },
  { source: { ...event, reviewOnly: true }, language: undefined },
  { source: { ...event, audio: "speech", reviewOnly: true }, language: "en" },
  { source: { ...event, reviewOnly: true }, language: "zh-Hans" },
])("staged drafts apply the same subject-first style to $language", ({ source, language }) => {
  const brief = writingBrief(source, language, "new transcript");
  expect(brief.match(/Make the phenomenon/g)).toHaveLength(1);
  expect(brief).toContain("impersonal voice");
  expect(brief).toContain("Markdown summary tables");
  expect(brief).toContain("colon-free title");
  expect(brief).toContain("ZERO visible captions on room photos");
  expect(brief).toContain("complementary");
  expect(brief).toContain("Never generate");
  expect(brief).toContain("new transcript");
  expect(brief).not.toMatch(/Edited Article|Slide transcript|Keep all substantive|1-4 sharp|pol_event_materials|\.\.\/event-recap/);
  expect(brief).toContain(language ? `in ${language} for the owner's private Post` : "bilingual editions");
});
