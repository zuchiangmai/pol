// From rakazo `packages/core/src/skills/agent-skill.test.ts`; README.md lists the changes.
import { describe, expect, it } from "vitest";
import { buildSkillMd, parseSkillMd } from "../src/agent-skill.ts";

const SAMPLE = `---
name: Daily standup
description: Prepare a concise standup update from recent work. Use when the user asks for standup notes or a status summary.
compatibility: optional-extra
allowed-tools: [shell, read_file]
long-desc: >-
  Folded description that spans
  multiple lines with strip chomping.
literal: |+
  Keep trailing newlines

  And blank lines.
---

# Daily standup

1. Scan recent commits and open tasks.
2. Summarize wins, plans, and blockers.
`;

describe("parseSkillMd", () => {
  it("parses name, description, body, and extra frontmatter keys", () => {
    const parsed = parseSkillMd(SAMPLE);
    expect("error" in parsed).toBe(false);
    if ("error" in parsed) return;
    expect(parsed.name).toBe("Daily standup");
    expect(parsed.description).toContain("standup");
    expect(parsed.body).toContain("# Daily standup");
    expect(parsed.frontmatter.compatibility).toBe("optional-extra");
    expect(parsed.frontmatter["allowed-tools"]).toEqual(["shell", "read_file"]);
    expect(String(parsed.frontmatter["long-desc"])).toBe(
      "Folded description that spans multiple lines with strip chomping.",
    );
    expect(String(parsed.frontmatter.literal)).toContain("Keep trailing newlines");
    expect(String(parsed.frontmatter.literal).endsWith("\n")).toBe(true);
  });

  it("parses nested metadata with wrapped plain scalar values", () => {
    const parsed = parseSkillMd(`---
name: ai-governance
description: >-
  Design an AI governance system with lifecycle gates, risk controls, and oversight.
metadata:
  tags: ai-governance, responsible-ai, model-risk, governance-operating-model,
    fairness, privacy, security
  source_repo: https://example.test/skills
---

Apply the governance controls.
`);
    expect("error" in parsed).toBe(false);
    if ("error" in parsed) return;
    expect(parsed.frontmatter.metadata).toEqual({
      tags: "ai-governance, responsible-ai, model-risk, governance-operating-model, fairness, privacy, security",
      source_repo: "https://example.test/skills",
    });
  });

  it("accepts comments after block scalar headers without changing their values", () => {
    for (const header of [">", ">-", ">2", ">2-", ">-2", "|", "|+", "|2", "|2+", "|+2"]) {
      for (const separator of [" ", "\t"]) {
        const doc = (suffix: string) =>
          `---\nname: Example\ndescription: ${header}${suffix}\n  First # content\n  Second\n---\n\n# Body\n`;
        const expected = parseSkillMd(doc(""));
        const parsed = parseSkillMd(doc(`${separator}# header comment`));
        expect("error" in expected, header).toBe(false);
        expect(parsed, `${header}${separator}`).toEqual(expected);
        if ("error" in parsed) continue;
        expect(parsed.description, header).toBe(
          header.startsWith(">") ? "First # content Second" : "First # content\nSecond",
        );
        expect(parsed.body).toContain("# Body");
      }
    }
  });

  it("does not treat a hash without separation as a block header comment", () => {
    const parsed = parseSkillMd("---\nname: Example\ndescription: >#comment\n  text\n---\n");
    expect(parsed).toMatchObject({ error: expect.any(String) });
  });

  it("preserves commas in quoted inline array items through save and reload", () => {
    const cases = [
      { input: '["sales, marketing", "ops"]', expected: ["sales, marketing", "ops"] },
      { input: "['sales, marketing', 'ops']", expected: ["sales, marketing", "ops"] },
      { input: "['we''re, ready', ops]", expected: ["we're, ready", "ops"] },
      {
        input: `[${JSON.stringify('say "hi, team"')}, ${JSON.stringify("path\\part, rest")}]`,
        expected: ['say "hi, team"', "path\\part, rest"],
      },
      { input: "[alpha, beta, gamma]", expected: ["alpha", "beta", "gamma"] },
    ];
    for (const { input, expected } of cases) {
      const parsed = parseSkillMd(`---\nname: Example\ndescription: Test\ntags: ${input}\n---\n`);
      expect("error" in parsed, input).toBe(false);
      if ("error" in parsed) continue;
      expect(parsed.frontmatter.tags, input).toEqual(expected);
      const reloaded = parseSkillMd(buildSkillMd(parsed));
      expect("error" in reloaded, input).toBe(false);
      if (!("error" in reloaded)) expect(reloaded.frontmatter.tags, input).toEqual(expected);
    }
  });

  it("keeps existing handling of unquoted scalar array items", () => {
    const parsed = parseSkillMd(
      "---\nname: Example\ndescription: Test\ntags: [plain, true, 2.5]\n---\n",
    );
    expect("error" in parsed).toBe(false);
    if (!("error" in parsed)) expect(parsed.frontmatter.tags).toEqual(["plain", true, 2.5]);
  });

  it("parses block scalar indicators with chomping and indent hints", () => {
    const doc = `---
name: Folded
description: >-
  Multi-line description
  that folds.
notes: |+
  Keep trailing newlines.


indent: |2
  Indented block
chomp-indent: |-2
  Chomp then indent
---

# Body
`;
    const parsed = parseSkillMd(doc);
    expect("error" in parsed).toBe(false);
    if ("error" in parsed) return;
    expect(parsed.description).toBe("Multi-line description that folds.");
    expect(parsed.frontmatter.notes).toBe("Keep trailing newlines.\n\n\n");
    expect(parsed.frontmatter.indent).toBe("Indented block\n");
    expect(parsed.frontmatter["chomp-indent"]).toBe("Chomp then indent");
  });

  it("preserves more-indented lines inside folded scalars", () => {
    const cases: Array<{ label: string; detail: string; expected: string }> = [
      {
        label: "adjacent indented fragment",
        detail: `>
  Intro line
  continues here
    more indented
    also indented
  outro line
`,
        // Matches yaml@2.9 folded semantics: newline separation, not space-fold.
        expected: "Intro line continues here\n  more indented\n  also indented\noutro line\n",
      },
      {
        label: "blank lines around indented list",
        detail: `>
  paragraph one
  still one

    - list item
    - two

  paragraph two
`,
        expected: "paragraph one still one\n\n  - list item\n  - two\n\nparagraph two\n",
      },
      {
        label: "indented block without surrounding blanks",
        detail: `>
  before
    code block
    line two
  after
`,
        expected: "before\n  code block\n  line two\nafter\n",
      },
    ];

    for (const { label, detail, expected } of cases) {
      const parsed = parseSkillMd(`---
name: Fold indent
description: Folded with indented fragment
detail: ${detail}---

# Body
`);
      expect("error" in parsed, label).toBe(false);
      if ("error" in parsed) return;
      expect(parsed.frontmatter.detail, label).toBe(expected);
    }
  });

  it("accepts leading blank lines, leading spaces, and a BOM before the opening fence", () => {
    for (const lead of ["\n", "\n\n", "  ", " \t\r\n", "\uFEFF\n", "\uFEFF\r\n  \n"]) {
      const parsed = parseSkillMd(`${lead}---\nname: A\ndescription: B\n---\nbody`);
      expect(parsed, JSON.stringify(lead)).toMatchObject({
        name: "A",
        description: "B",
        body: "body",
      });
    }
  });

  it("accepts trailing spaces or tabs after the opening fence", () => {
    const parsed = parseSkillMd("--- \nname: A\ndescription: B\n---\nbody");
    expect(parsed).toMatchObject({ name: "A", description: "B", body: "body" });
    expect(parseSkillMd("---\t\nname: A\ndescription: B\n---\nbody")).toMatchObject({
      body: "body",
    });
  });

  it("does not treat a longer dash line as the closing fence", () => {
    expect(parseSkillMd("---\nname: A\ndescription: B\n----\nbody")).toMatchObject({
      error: expect.any(String),
    });
  });

  it("gives a clean body when the closing fence has trailing spaces", () => {
    for (const closing of ["---  \n", "---\t\n"]) {
      const parsed = parseSkillMd(`---\nname: A\ndescription: B\n${closing}body\nmore`);
      expect(parsed, JSON.stringify(closing)).toMatchObject({ body: "body\nmore" });
    }
    expect(parseSkillMd("---\r\nname: A\r\ndescription: B\r\n---  \r\nbody")).toMatchObject({
      body: "body",
    });
  });

  it("stays fast on long whitespace around the fences", () => {
    for (const text of [
      `${" ".repeat(200_000)}x`,
      `---${" ".repeat(200_000)}x`,
      `---\nname: A\n${"---\n".repeat(50_000)}${" ".repeat(100_000)}x`,
    ]) {
      expect(parseSkillMd(text)).toMatchObject({ error: expect.any(String) });
    }
  }, 20_000);

  it("requires name and description", () => {
    expect(parseSkillMd("---\nname: x\n---\nbody")).toEqual({
      error: "SKILL.md frontmatter requires description.",
    });
    expect(parseSkillMd("no frontmatter")).toMatchObject({ error: expect.any(String) });
  });

  it("rejects overlong names", () => {
    const name = "N".repeat(81);
    expect(parseSkillMd(`---\nname: ${name}\ndescription: ok\n---\nbody`)).toEqual({
      error: "Skill name must be at most 80 characters.",
    });
  });

  it("keeps legacy plain descriptions containing a colon and uses the last duplicate key", () => {
    const parsed = parseSkillMd(`---
name: First name
name: Example
description: Use when: the user asks for a status summary.
---
`);
    expect(parsed).toMatchObject({
      name: "Example",
      description: "Use when: the user asks for a status summary.",
    });
  });

  it("keeps legacy null frontmatter values as the string null", () => {
    const parsed = parseSkillMd("---\nname: null\ndescription: null\n---\n");
    expect(parsed).toMatchObject({ name: "null", description: "null" });
    if ("error" in parsed) return;
    const reloaded = parseSkillMd(buildSkillMd(parsed));
    expect(reloaded).toMatchObject({ name: "null", description: "null" });
  });

  it("rejects malformed YAML with many escaped quotes", () => {
    const parsed = parseSkillMd(`---\nname: Example\ndescription: "${'\\"'.repeat(40_000)}\n---\n`);
    expect(parsed).toMatchObject({ error: expect.any(String) });
  });

  it("preserves legacy indicator-prefixed descriptions", () => {
    for (const description of ["[WIP] thing", "*bold* text", "@user helper", "`code` helper"]) {
      expect(parseSkillMd(`---\nname: Example\ndescription: ${description}\n---\n`)).toMatchObject({
        description,
      });
    }
  });

  it("uses YAML comment semantics for plain descriptions", () => {
    expect(parseSkillMd("---\nname: Example\ndescription: foo # note\n---\n")).toMatchObject({
      description: "foo",
    });
  });

  it("rejects malformed block comments containing Unicode separators", () => {
    const parsed = parseSkillMd(
      `---\nname: Example\ndescription: |${" ".repeat(45_000)}#${" ".repeat(45_000)}\u2028bad\nmetadata: [\n---\n`,
    );
    expect(parsed).toMatchObject({ error: expect.any(String) });
  });

  it("keeps backslashes literal in valid scalars when another line needs repair", () => {
    for (const value of [String.raw`Reads "C:\Users\me"`, String.raw`'path "C:\dir"'`]) {
      const parsed = parseSkillMd(
        `---\nname: Example\ndescription: ${value}\nmetadata: a: b\n---\n`,
      );
      expect(parsed).toMatchObject({
        description: value.startsWith("'") ? value.slice(1, -1) : value,
      });
    }
  });

  it("keeps legacy tab-indented metadata", () => {
    const parsed = parseSkillMd(
      "---\nname: Example\ndescription: Legacy tabs\nmetadata:\n\tversion: 1\n\ttags:\n\t\t- one\n---\n",
    );
    expect(parsed).toMatchObject({ frontmatter: { metadata: { version: 1, tags: ["one"] } } });
  });

  it("handles long scalar separators during legacy repair", () => {
    const parsed = parseSkillMd(
      `---\nname: Example\ndescription:${" ".repeat(90_000)}plain\nmetadata: [\n---\n`,
    );
    expect(parsed).toMatchObject({ error: expect.any(String) });
  });

  it("rejects malformed YAML after many blank lines", () => {
    const parsed = parseSkillMd(`---\n${"\n".repeat(90_000)}invalid: [\n---\n`);
    expect(parsed).toMatchObject({ error: expect.any(String) });
  });

  it("rejects recursive aliases and excessively nested frontmatter", () => {
    const recursive = parseSkillMd(`---
name: Example
description: Recursive metadata
metadata: &metadata
  child: *metadata
---
`);
    expect(recursive).toMatchObject({ error: expect.stringContaining("recursive YAML aliases") });

    const nested = [
      "---",
      "name: Example",
      "description: Nested metadata",
      "metadata:",
      ...Array.from({ length: 34 }, (_, index) => `${"  ".repeat(index + 1)}level${index}:`),
      `${"  ".repeat(35)}value: too deep`,
      "---",
      "",
    ].join("\n");
    expect(parseSkillMd(nested)).toMatchObject({
      error: expect.stringContaining("nested too deeply"),
    });
  });
});

describe("buildSkillMd", () => {
  it("round-trips and preserves extra keys", () => {
    const parsed = parseSkillMd(SAMPLE);
    if ("error" in parsed) throw new Error(parsed.error);
    const rebuilt = buildSkillMd(parsed);
    const again = parseSkillMd(rebuilt);
    if ("error" in again) throw new Error(again.error);
    expect(again.name).toBe(parsed.name);
    expect(again.description).toBe(parsed.description);
    expect(again.frontmatter.compatibility).toBe("optional-extra");
    expect(again.body.trim()).toBe(parsed.body.trim());
  });

  it("round-trips nested metadata and multiline values", () => {
    const doc = `---
name: Nested
description: Preserve nested metadata
metadata:
  owner:
    team: Platform
    note: |-
      First line
      Second line
  tags:
    - one
    - two
---

Body.
`;
    const parsed = parseSkillMd(doc);
    if ("error" in parsed) throw new Error(parsed.error);
    const rebuilt = buildSkillMd(parsed);
    const reloaded = parseSkillMd(rebuilt);
    if ("error" in reloaded) throw new Error(reloaded.error);
    expect(reloaded.frontmatter.metadata).toEqual(parsed.frontmatter.metadata);
  });

  it("round-trips keep-chomp and strip-chomp block scalars", () => {
    const doc = `---
name: Chomp
description: Round-trip chomp
notes: |+
  Keep trailing newlines.


strip: |-
  No trailing newline
clip: |
  One trailing newline
---

# Body
`;
    const parsed = parseSkillMd(doc);
    if ("error" in parsed) throw new Error(parsed.error);
    expect(parsed.frontmatter.notes).toBe("Keep trailing newlines.\n\n\n");
    expect(parsed.frontmatter.strip).toBe("No trailing newline");
    expect(parsed.frontmatter.clip).toBe("One trailing newline\n");
    const rebuilt = buildSkillMd(parsed);
    const again = parseSkillMd(rebuilt);
    if ("error" in again) throw new Error(again.error);
    expect(again.frontmatter.notes).toBe(parsed.frontmatter.notes);
    expect(again.frontmatter.strip).toBe(parsed.frontmatter.strip);
    expect(again.frontmatter.clip).toBe(parsed.frontmatter.clip);
  });

  it("rejects overlong structured names", () => {
    expect(() => buildSkillMd({ name: "N".repeat(81), description: "ok", body: "body" })).toThrow(
      /at most 80 characters/,
    );
  });

  it("refuses fields their author must change", () => {
    for (const fields of [
      { name: "", description: "ok" },
      { name: "ok", description: "" },
      { name: "N".repeat(81), description: "ok" },
      { name: "ok", description: "D".repeat(2001) },
    ]) {
      expect(() => buildSkillMd({ ...fields, body: "body" })).toThrow(/^Skill (name|description)/);
    }
  });

  it.each([2, 3])(
    "round-trips multiline keep-chomp values with %i trailing newlines",
    (trailing) => {
      const notes = `First step\n\n  Nested step\nLast step${"\n".repeat(trailing)}`;
      const parsed = parseSkillMd(`---
name: Release notes
description: Prepare release notes
notes: |+
  First step

    Nested step
  Last step${"\n".repeat(trailing)}---

Write the notes.
`);
      if ("error" in parsed) throw new Error(parsed.error);
      expect(parsed.frontmatter.notes).toBe(notes);

      const again = parseSkillMd(buildSkillMd(parsed));
      if ("error" in again) throw new Error(again.error);
      expect(again.frontmatter.notes).toBe(notes);
    },
  );
});

describe("SKILL.md quoted frontmatter values", () => {
  const resave = (md: string): string => {
    const parsed = parseSkillMd(md);
    if ("error" in parsed) throw new Error(parsed.error);
    return buildSkillMd(parsed);
  };

  it.each([
    'Use when the user says "ship it", then deploy.',
    "Paths like C:\\Users, #win",
    "Tabs\tand, commas",
    '"quoted" start',
  ])("keeps %j unchanged across saves", (description) => {
    let md = buildSkillMd({ name: "s", description, body: "b" });
    for (let i = 0; i < 3; i += 1) md = resave(md);
    const parsed = parseSkillMd(md);
    expect("error" in parsed ? parsed.error : parsed.description).toBe(description);
  });

  it("keeps string frontmatter that looks like a number or boolean a string", () => {
    const md = resave('---\nname: s\ndescription: d\nversion: "1.10"\nbeta: "true"\n---\nb\n');
    const parsed = parseSkillMd(md);
    if ("error" in parsed) throw new Error(parsed.error);
    expect(parsed.frontmatter.version).toBe("1.10");
    expect(parsed.frontmatter.beta).toBe("true");
  });

  it("parses a doubled single quote as one quote", () => {
    const parsed = parseSkillMd("---\nname: s\ndescription: 'it''s here'\n---\nb\n");
    expect("error" in parsed ? parsed.error : parsed.description).toBe("it's here");
  });

  it("keeps a hand-written double-quoted value when the escape is not JSON", () => {
    const parsed = parseSkillMd('---\nname: s\ndescription: "C:\\path"\n---\nb\n');
    expect("error" in parsed ? parsed.error : parsed.description).toBe("C:\\path");
  });

  it("leaves plain descriptions unquoted", () => {
    for (const description of ["Deploy the app", "don't panic"]) {
      const md = buildSkillMd({ name: "s", description, body: "b" });
      expect(md).toContain(`description: ${description}\n`);
    }
  });
});
