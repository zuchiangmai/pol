import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { archiveReading, BOT_SKILL_DIR, botSkill, buildBotMemoryFiles, builtinSkill } from "../src/bot-skills.ts";
import { FEED_BRIEF_INSTRUCTIONS } from "../src/city-feed.ts";
import { editorialInstructions, editorialSkills, pressSkill, writingSkill } from "../src/editorial-skills.ts";
import { recapBrief } from "../src/job-instructions.ts";
import { parseBotSkillMarkdown, renderBotSkillMarkdown } from "../src/muse-memory.ts";
import { CITY_AGENT_BUILTIN_SKILLS, changeSkill, builtins as skillBuiltins } from "../src/skill-catalog.ts";
import { AgentStore } from "../src/store.ts";

const SKILLS_DIR = resolve(import.meta.dirname, "../../../deploy/agent-vm/skills");

const FOURTEEN_LANGUAGES = ["th", "vi", "id", "zh-Hans", "zh-Hant", "ja", "ko", "en", "ru", "es", "pt", "de", "fr", "hi"] as const;

const REQUIRED_EDITORIAL_SLUGS = [
  "writing",
  "recording-materials",
  "press",
  "event-recap",
  "editorial-review",
  "post-distribution",
] as const;

describe("characterization: versioned editorial SKILL.md files and 0209/0212/0214/0220 invariants", () => {
  test("0214: parseBotSkillMarkdown and renderBotSkillMarkdown round-trip semver version and optional contributor DID while preserving bounds and directive rejection", () => {
    const contributorDid = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
    const raw = [
      "---",
      "name: recap-check",
      'description: "Verify speaker credits and figure captions."',
      "version: 1.0.0",
      `contributor: ${contributorDid}`,
      "---",
      "",
      "# Recap Check",
      "",
      "1. Verify speaker attribution in body.speakers.",
      "2. Omit captions on on-site room photos.",
    ].join("\n");

    const parsed = parseBotSkillMarkdown(raw, "recap-check");
    expect(parsed.version).toBe("1.0.0");
    expect(parsed.contributor).toBe(contributorDid);
    expect(parsed.skill.version).toBe("1.0.0");
    expect(parsed.skill.contributor).toBe(contributorDid);
    expect(parsed.skill.steps).toHaveLength(2);
    expect(botSkill({ ...parsed.skill })).toEqual(parsed.skill);

    const rendered = renderBotSkillMarkdown("recap-check", parsed.skill);
    expect(rendered).toContain("version: 1.0.0");
    expect(rendered).toContain(`contributor: ${contributorDid}`);
    const reparsed = parseBotSkillMarkdown(rendered, "recap-check");
    expect(reparsed.version).toBe("1.0.0");
    expect(reparsed.contributor).toBe(contributorDid);
    expect(reparsed.skill).toEqual(parsed.skill);

    const withoutOptional = renderBotSkillMarkdown("plain-skill", {
      name: "plain-skill",
      summary: "Plain summary.",
      steps: ["Run one step."],
    });
    expect(withoutOptional).not.toContain("version:");
    expect(withoutOptional).not.toContain("contributor:");
    const reparsedPlain = parseBotSkillMarkdown(withoutOptional, "plain-skill");
    expect(reparsedPlain.version).toBeUndefined();
    expect(reparsedPlain.contributor).toBeUndefined();

    expect(() => parseBotSkillMarkdown("---\nname: bad-ver\ndescription: Test\nversion: v1.0\n---\n\n1. Step\n", "bad-ver")).toThrow(
      /version/i,
    );
    expect(() => parseBotSkillMarkdown("---\nname: bad-did\ndescription: Test\ncontributor: @lauran\n---\n\n1. Step\n", "bad-did")).toThrow(
      /contributor|DID/i,
    );
    expect(() =>
      parseBotSkillMarkdown(
        "---\nname: sneaky\ndescription: Test\ndisable-model-invocation: true\nversion: 1.0.0\n---\n\n1. Step\n",
        "sneaky",
      ),
    ).toThrow(/disable-model-invocation/i);
    expect(() =>
      parseBotSkillMarkdown(
        "---\nname: sneaky\ndescription: Test\ndisable_model_invocation: true\nversion: 1.0.0\n---\n\n1. Step\n",
        "sneaky",
      ),
    ).toThrow(/disable-model-invocation/i);

    const directiveDid = "did:web:disable-model-invocation";
    const didSkill = botSkill({
      name: "did-roundtrip",
      summary: "Verify DID values with directive substrings.",
      steps: ["Preserve contributor DID."],
      version: "1.0.0",
      contributor: directiveDid,
    });
    const renderedDid = renderBotSkillMarkdown("did-roundtrip", didSkill);
    const parsedDid = parseBotSkillMarkdown(renderedDid, "did-roundtrip");
    expect(parsedDid.contributor).toBe(directiveDid);
    expect(parsedDid.skill).toEqual(didSkill);

    const tenSteps = Array.from({ length: 10 }, (_, idx) => `${idx + 1}. ${"S".repeat(600)}`).join("\n");
    const bounded = parseBotSkillMarkdown(`---\nname: bounded\ndescription: Bounds check\nversion: 1.2.3\n---\n\n${tenSteps}\n`, "bounded");
    expect(bounded.skill.steps).toHaveLength(8);
    for (const step of bounded.skill.steps) {
      expect(step.length).toBeLessThanOrEqual(512);
    }
  });

  test("0214: every deploy/agent-vm/skills/<slug>/SKILL.md carries version 1.0.0, retired archive-manuscript is deleted, and builtins prevent owner shadowing", async () => {
    expect(existsSync(join(SKILLS_DIR, "archive-manuscript"))).toBe(false);

    const slugs = readdirSync(SKILLS_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();

    for (const required of [...REQUIRED_EDITORIAL_SLUGS, "archive-reading", "careful-translation", "event-feed", "post-and-zupost"]) {
      expect(slugs).toContain(required);
    }

    for (const slug of slugs) {
      const mdPath = join(SKILLS_DIR, slug, "SKILL.md");
      expect(existsSync(mdPath), `Missing ${mdPath}`).toBe(true);
      const raw = readFileSync(mdPath, "utf8");
      const parsed = parseBotSkillMarkdown(raw, slug);
      expect(parsed.version, `${slug} must pin semver version 1.0.0`).toBe("1.0.0");
      expect(skillBuiltins.has(slug), `${slug} must be registered in skill-catalog builtins`).toBe(true);
    }

    expect(editorialSkills.map((s) => s.name)).toEqual([...REQUIRED_EDITORIAL_SLUGS]);
    expect(writingSkill.version).toBe("1.0.0");
    expect(pressSkill.version).toBe("1.0.0");
    expect(archiveReading.name).toBe("archive-reading");
    expect(archiveReading.version).toBe("1.0.0");

    const { files } = buildBotMemoryFiles("", [...editorialSkills, archiveReading]);
    for (const skill of [...editorialSkills, archiveReading]) {
      const staged = files.find((f) => f.path === `${BOT_SKILL_DIR}/${skill.name}/SKILL.md`);
      expect(staged).toBeDefined();
      const text = Buffer.from(staged!.bytes).toString("utf8");
      expect(text).toContain("version: 1.0.0");
      for (const step of skill.steps) {
        expect(step.length).toBeLessThan(512);
      }
    }

    const store = await AgentStore.open(":memory:");
    try {
      const scope = { city: "city", owner: "owner", bot: "pol" };
      for (const slug of slugs) {
        expect(() =>
          changeSkill(
            store,
            scope,
            { bot: "pol", action: "save", slug: "", revision: "", name: slug, summary: "Shadow attempt", steps: ["Step 1"] },
            1,
          ),
        ).toThrow(/Choose a different skill name/);
      }
    } finally {
      await store.close();
    }
  });

  test("0209 & 0220: Recap skills, post-and-zupost, and editorialInstructions enforce standalone Recap, speaker-only byline, caption split, X Article-only routing, and pending-review receipt check", () => {
    const recap = editorialSkills.find((s) => s.name === "event-recap");
    const dist = editorialSkills.find((s) => s.name === "post-distribution");
    expect(recap).toBeDefined();
    expect(dist).toBeDefined();

    const recapText = recap!.steps.join("\n");
    const distText = dist!.steps.join("\n");
    const zupostDoc = readFileSync(join(SKILLS_DIR, "post-and-zupost", "SKILL.md"), "utf8");

    for (const surface of [recapText, editorialInstructions(true), editorialInstructions(false, "zh-Hans")]) {
      expect(surface).toContain('workKind:"recap"');
      expect(surface).toContain("body.speakers");
      expect(surface).toContain("contributor");
      expect(surface).toMatch(/never.*creator/i);
      expect(surface).toMatch(/without a caption for room photos|zero visible caption/i);
      expect(surface).toContain("mediaPath");
      expect(surface).toContain("slide");
      expect(surface).toContain("caption");
      expect(surface).toContain("Never generate images");
    }

    for (const surface of [distText, zupostDoc]) {
      expect(surface).toMatch(/X Article/i);
      expect(surface).toMatch(/never.*x-long/i);
      expect(surface).toMatch(/never.*thread|not.*split.*thread/i);
    }

    for (const surface of [distText, editorialInstructions(true), editorialInstructions(false, "en")]) {
      expect(surface).toContain("pol_deliver_draft");
      expect(surface).toContain("post_article");
      expect(surface).toMatch(/receipt/i);
      expect(surface).toMatch(/pending-review|No public actions|human review/i);
      expect(surface).toMatch(/never automatically select an account/i);
    }

    const withAudio = editorialInstructions(true);
    const withoutAudio = editorialInstructions(false, "zh-Hans");
    expect(withAudio).toContain("/workspace/inputs/session.json");
    expect(withAudio).toContain("/workspace/work/deck/deck-manifest.json");
    expect(withAudio).toContain("pol_transcribe_audio");
    expect(withAudio).toContain("/workspace/inputs/recording.txt");
    expect(withAudio).toContain("bilingual editions (en and zh-Hans)");
    expect(withAudio).toContain("timeLabel (m:ss)");
    expect(withAudio).toMatch(/kind:"quote"|verbatim quotes/i);
    expect(editorialInstructions(false)).toContain("timeLabel (m:ss)");
    expect(withAudio.split("/opt/pol-agent/skills/press/SKILL.md")).toHaveLength(2);
    expect(withAudio).not.toContain("../");
    expect(withAudio).not.toContain("pol_event_materials");

    expect(withoutAudio).toContain("in zh-Hans for the owner's private Post");
    expect(withoutAudio).not.toContain("pol_transcribe_audio");
    expect(withoutAudio).not.toContain("bilingual editions");
    expect(recapBrief({ id: "src", event: "ev", from: [], pictures: [] }, "zh-Hans")).not.toContain("pol_transcribe_audio");
  });

  test("0212: careful-translation supports all 14 target languages and contains zero retired @MM:SS #N, [MM:SS], or slide:N deck-coupled manuscript syntax", () => {
    const translationDoc = readFileSync(join(SKILLS_DIR, "careful-translation", "SKILL.md"), "utf8");
    for (const lang of FOURTEEN_LANGUAGES) {
      expect(translationDoc, `careful-translation must list target language ${lang}`).toContain(lang);
    }
    expect(translationDoc).not.toMatch(/@MM:SS|#N\b|\[MM:SS\]|slide:(?:N|\d+)/);
    expect(translationDoc).toContain("pol_deliver_draft");
  });

  test("0225: event-feed SKILL.md drives FEED_BRIEF_INSTRUCTIONS and built-in city agent skill mappings cover replay, recap, and feed", () => {
    const eventFeed = builtinSkill("event-feed");
    expect(eventFeed.name).toBe("event-feed");
    expect(eventFeed.version).toBe("1.0.0");
    expect(eventFeed.steps.length).toBeGreaterThan(0);
    expect(eventFeed.steps.length).toBeLessThanOrEqual(8);
    expect(FEED_BRIEF_INSTRUCTIONS).toContain(eventFeed.summary);
    for (const step of eventFeed.steps) {
      expect(step.length).toBeLessThanOrEqual(512);
      expect(FEED_BRIEF_INSTRUCTIONS).toContain(step);
    }
    expect(CITY_AGENT_BUILTIN_SKILLS).toEqual({
      replay: ["recording-materials", "careful-translation"],
      recap: ["event-recap", "press", "writing", "editorial-review", "post-distribution"],
      feed: ["event-feed", "press"],
    });
  });
});
