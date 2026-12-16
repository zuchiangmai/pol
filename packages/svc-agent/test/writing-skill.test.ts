import { describe, expect, test } from "vitest";
import { buildBotMemoryFiles } from "../src/bot-skills.ts";
import { editorialSkills } from "../src/editorial-skills.ts";
import { personalFacts } from "../src/personal-facts.ts";
import { buildSystemPrompt } from "../src/roles.ts";
import { AgentStore } from "../src/store.ts";
import { writingDirections } from "../src/writing-skill.ts";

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
