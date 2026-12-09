import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { checkDocs } from "./check-docs.ts";

function seedMinimalRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "pol-check-docs-"));
  mkdirSync(join(dir, "scripts"), { recursive: true });
  mkdirSync(join(dir, "docs"), { recursive: true });
  mkdirSync(join(dir, ".agents/skills/pol-pr"), { recursive: true });

  writeFileSync(join(dir, "CLAUDE.md"), "@AGENTS.md\n");
  writeFileSync(join(dir, "scripts/check-deps-exempt.json"), "[]\n");
  writeFileSync(join(dir, "scripts/check-docs.ts"), "export {};\n");
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name: "fixture",
      scripts: {
        "verify:static": "npm run check:docs",
        "check:docs": "node scripts/check-docs.ts",
      },
    }),
  );
  writeFileSync(join(dir, "AGENTS.md"), "# AGENTS\n\nSee [Arch](ARCHITECTURE.md#automated-gates) and `scripts/check-deps-exempt.json`.\n");
  writeFileSync(
    join(dir, "CONTRIBUTING.md"),
    "# Contributing\n\nKeep `scripts/check-deps-exempt.json` clean and use [pol-pr](.agents/skills/pol-pr/SKILL.md).\n",
  );
  writeFileSync(
    join(dir, "ARCHITECTURE.md"),
    "# Architecture\n\n## Automated gates\n\n| Command | Enforces |\n|---|---|\n| `npm run check:docs` | Doc hygiene |\n",
  );
  writeFileSync(
    join(dir, ".agents/skills/pol-pr/SKILL.md"),
    "---\nname: pol-pr\ndescription: Open a pull request after running gates.\n---\n\n# pol-pr\n\nSee [CONTRIBUTING](../../../CONTRIBUTING.md).\n",
  );
  return dir;
}

test("real pol repository passes checkDocs with zero violations", () => {
  const root = join(import.meta.dirname, "..");
  expect(checkDocs(root)).toEqual([]);
});

test("checkDocs catches diverged CLAUDE.md, broken links/anchors, dead inline paths, tombstones, bad skill frontmatter, and unwired check:* scripts", () => {
  const dir = seedMinimalRepo();
  try {
    expect(checkDocs(dir)).toEqual([]);

    writeFileSync(join(dir, "CLAUDE.md"), "# Diverged copy\n");
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name: "fixture",
        scripts: {
          "verify:static": "npm run check:docs",
          "check:docs": "node scripts/check-docs.ts",
          "check:unwired": "node scripts/check-docs.ts",
        },
      }),
    );
    writeFileSync(
      join(dir, "docs/guide.md"),
      [
        "# Guide",
        "",
        "Broken [link](./missing.md) and bad [anchor](../ARCHITECTURE.md#nonexistent).",
        "Stale inline path `packages/ghost/src/index.ts`.",
        "Retired API `ctx.views.show` and `lockdown()` in SES compartment.",
        "Retired UI shims `UiService` and `ctx.ui.register` must not return.",
        "Stale i18n rule: keep canonical Chinese source keys verbatim.",
        "Legacy client wrapper: keep actions inside src/client/face.ts.",
        "Retired boot architecture: pol runs three Cordis plugin trees with REQUIRED.page.",
        "```ts",
        "const ignoredInsideCodeFence = 'packages/does-not-exist/foo.ts';",
        "```",
      ].join("\n"),
    );
    mkdirSync(join(dir, ".agents/skills/unlisted-skill"), { recursive: true });
    writeFileSync(join(dir, ".agents/skills/unlisted-skill/SKILL.md"), "# Missing frontmatter\n");

    const hits = checkDocs(dir);
    const rules = hits.map((h) => h.rule);
    expect(rules).toContain("claude-pointer");
    expect(rules).toContain("doc-link");
    expect(rules).toContain("doc-path");
    expect(rules).toContain("tombstone-term");
    expect(rules).toContain("doc-set-sync");
    expect(hits.some((h) => h.message.includes("does-not-exist"))).toBe(false);
    expect(hits.filter((h) => h.rule === "doc-link")).toHaveLength(2);
    expect(hits.some((h) => h.rule === "tombstone-term" && h.message.includes("UiService"))).toBe(true);
    expect(hits.some((h) => h.rule === "tombstone-term" && h.message.includes("ctx.ui."))).toBe(true);
    expect(hits.some((h) => h.rule === "tombstone-term" && h.message.includes("src/client/face.ts"))).toBe(true);
    expect(hits.some((h) => h.rule === "tombstone-term" && h.message.includes("three Cordis plugin trees"))).toBe(true);
    expect(hits.some((h) => h.rule === "tombstone-term" && h.message.includes("REQUIRED.page"))).toBe(true);
    expect(hits.some((h) => h.message.includes("check:unwired") && h.file === "package.json")).toBe(true);
    expect(hits.some((h) => h.file.includes("unlisted-skill") && h.message.includes("frontmatter"))).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
