import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";

const root = join(import.meta.dirname, "..");
const portable = join(root, "packages/srv-demos/skills");
const vm = join(root, "deploy/agent-vm");

function guides(dir: string) {
  return readdirSync(dir)
    .filter((name) => existsSync(join(dir, name, "SKILL.md")))
    .sort();
}

test("the VM packs the portable guides and resources, except for its native Garden kit", () => {
  const temp = mkdtempSync(join(tmpdir(), "pol-agent-skills-"));
  const out = join(temp, "skills");
  try {
    execFileSync(process.execPath, [join(vm, "pack-skills.mjs"), out]);
    expect(guides(out)).toEqual(guides(portable));
    expect(guides(join(vm, "skills"))).toEqual(["garden-creator-site"]);
    for (const slug of guides(out)) {
      const source = slug === "garden-creator-site" ? join(vm, "skills") : portable;
      const file = join(out, slug, "SKILL.md");
      expect(readFileSync(file, "utf8"), slug).toBe(readFileSync(join(source, slug, "SKILL.md"), "utf8"));
    }
    for (const rel of ["garden-creator-site/files.mjs", "garden-creator-site/scripts/baker.mjs", "press/scripts/check.py"]) {
      expect(existsSync(join(out, rel)), rel).toBe(true);
    }
    for (const dir of [portable, out]) {
      for (const path of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
        if (!path.endsWith(".md")) continue;
        const file = join(dir, path);
        const text = readFileSync(file, "utf8");
        expect(text, path).not.toMatch(/\bpol_\w+\b|mcp\(\s*["']/);
        for (const [, link] of text.matchAll(/\]\(([^\s:)]+\.md)\)/g)) {
          if (link) expect(existsSync(join(dirname(file), link)), `${path} -> ${link}`).toBe(true);
        }
      }
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
