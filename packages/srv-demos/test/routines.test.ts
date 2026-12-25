import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseSkill } from "agents/skills";
import { describe, expect, it } from "vitest";
import { openServer, say } from "./support.ts";

describe("routines", () => {
  it("refuses a schedule that is not valid, and keeps the one before", async () => {
    const server = await openServer(() => say("ok"));
    const base = { ownerId: "alice", botId: "demos", name: "Daily", prompt: "Sum up." };
    const routine = server.routines.upsert({ ...base, schedule: "0 9 * * *" });
    expect(() => server.routines.upsert({ ...base, id: routine.id, schedule: "every day" })).toThrow('Schedule "every day"');
    expect(() => server.routines.upsert({ ...base, schedule: "0 9 * * *", timezone: "Mars/Base" })).toThrow("Mars/Base");
    expect(() => server.routines.upsert({ ...base, schedule: "2020-01-01T00:00:00" })).toThrow("no next run");
    expect(server.routines.list({ ownerId: "alice" })).toMatchObject([{ id: routine.id, schedule: "0 9 * * *" }]);
  });
});

describe("a Bot's own skills", () => {
  it("keep a summary that is not plain YAML", async () => {
    const server = await openServer(() => say("ok"));
    const summary = 'Weekly: collect "wins", then post #team';
    const change = { slug: "weekly-brief", action: "upsert", name: "Weekly", summary, steps: ["Collect", "Post"] };
    server.bots.update({ ownerId: "alice", botId: "writer", skillChangeJson: JSON.stringify(change) });
    const path = join(server.engine.vmPool.botWorkspaceDir("alice", "writer"), ".agents", "skills", "weekly-brief", "SKILL.md");
    const parsed = parseSkill(readFileSync(path, "utf8"), { directory: "weekly-brief" });
    expect(parsed).toMatchObject({ ok: true });
    expect(JSON.stringify(parsed)).toContain(JSON.stringify(summary).slice(1, -1));
    expect(await server.engine.routines.renderSkillsPrompt("alice", "writer")).toContain("weekly-brief");
  });

  it("refuse a file without a name or a description", async () => {
    const server = await openServer(() => say("ok"));
    const change = { slug: "broken", action: "upsert", markdown: "# No frontmatter" };
    expect(() => server.bots.update({ ownerId: "alice", botId: "writer", skillChangeJson: JSON.stringify(change) })).toThrow(
      "Skill broken:",
    );
  });
});
