import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";

test("Garden commissions start with no other creator’s content, styling or assets", () => {
  const root = resolve(import.meta.dirname, "../../..");
  const tool = join(root, ".agents/skills/garden-creator-site/scripts/site.mjs");
  const site = mkdtempSync(join(tmpdir(), "garden-creator-"));
  const run = (op: string) => execFileSync(process.execPath, [tool, op, site], { cwd: root, stdio: "pipe" });
  try {
    run("init");
    expect(readdirSync(site).sort()).toEqual(["home.html", "page.html", "post.html", "profile.json", "public", "tag.html"]);
    expect(readdirSync(join(site, "public"))).toEqual([]);
    expect(readFileSync(join(site, "home.html"), "utf8")).toBe("");
    const profile = join(site, "profile.json");
    expect(JSON.parse(readFileSync(profile, "utf8"))).toEqual({ name: "", tagline: "", zh: "", th: "" });
    writeFileSync(profile, JSON.stringify({ name: "Test", tagline: "Test" }));
    expect(() => run("build")).toThrow("original home.html");
    expect(() => run("init")).toThrow("empty directory");
    expect(JSON.parse(readFileSync(profile, "utf8")).name).toBe("Test");
  } finally {
    rmSync(site, { recursive: true, force: true });
  }
});
