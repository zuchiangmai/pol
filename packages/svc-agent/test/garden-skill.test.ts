import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { buildSystemPrompt } from "../src/roles.ts";

test("the general assistant discovers the Garden kit and edits the selected version only on request", () => {
  const prompt = buildSystemPrompt({ plugins: ["garden"] });
  expect(prompt).toContain("/opt/pol-agent/skills/garden-creator-site/SKILL.md");
  expect(prompt).not.toContain("Selected-Garden.html");
  const attachmentPaths = ["/workspace/inputs/Selected-Garden.html", "/workspace/inputs/Selected-Garden.json"];
  const revision = buildSystemPrompt({ attachmentPaths, turnAttachments: attachmentPaths });
  const later = buildSystemPrompt({ attachmentPaths, turnAttachments: [] });
  expect(later).not.toContain("Use Selected-Garden.json");
  expect(later).toContain("previous selection");
  expect(revision).toContain("Use Selected-Garden.json");
  expect(revision).toContain("pol_deliver_draft");
  expect(revision).toContain('"garden":true');

  const missingGarden = buildSystemPrompt({ bot: "custom", plugins: ["events"] });
  expect(missingGarden).not.toContain("/opt/pol-agent/skills/garden-creator-site/SKILL.md");
  expect(missingGarden).toContain('waitForApps ["garden"]');

  const noVision = buildSystemPrompt({ bot: "pol", plugins: ["garden"], uses: ["records", "blobs"] });
  expect(noVision).not.toContain("/opt/pol-agent/skills/garden-creator-site/SKILL.md");
  expect(noVision).toContain("vision and blobs");

  const withWho = buildSystemPrompt({ bot: "pol", plugins: ["garden", "who"] });
  expect(withWho).toContain("/opt/pol-agent/skills/garden-creator-site/SKILL.md");
  expect(withWho).toContain("who.issue");
  expect(withWho).toContain("garden.import");
});

test("the staged Garden kit builds and checks a portable site outside a checkout", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pol-garden-kit-"));
  const node = (...args: string[]) =>
    execFileSync(process.execPath, args, {
      cwd,
      env: { ...process.env, POL_ROOT: "", PLAYWRIGHT_MODULE: "" },
      encoding: "utf8",
      stdio: "pipe",
    });
  try {
    node(join(import.meta.dirname, "../../../deploy/agent-vm/pack-skills.mjs"), "skills");
    const kit = "skills/garden-creator-site";
    expect(readFileSync(join(cwd, kit, "SKILL.md"), "utf8")).toContain("pol_deliver_draft");
    const commission = readFileSync(join(cwd, kit, "commission.md"), "utf8");
    expect(commission).toContain("owner chooses");
    expect(commission).toContain("Public availability does not give permission");
    expect(commission).toContain("world-class");
    expect(commission).toContain("professional identity");
    expect(commission).toContain("single anecdote");
    const guidance = readFileSync(join(cwd, kit, "SKILL.md"), "utf8");
    expect(guidance).toContain("garden.credits");
    expect(guidance).toContain("business contact");
    expect(guidance).toContain("official website");
    expect(guidance).toContain("verification only");
    expect(guidance).toContain("never display or link raw PDFs");
    expect(guidance).not.toContain("Keep any source file secondary");
    expect(guidance).not.toContain("Ask for a required missing portrait");
    expect(guidance).toContain("archive.materials");
    expect(guidance).toContain("entire past event row");
    expect(guidance).toContain("only an announcement");
    expect(guidance).toContain("Speaker");
    expect(guidance).toContain("Editor");
    expect(guidance).toContain("Never improvise an ad-hoc static HTML editorial adaptation");
    const script = join(kit, "scripts/site.mjs");
    node(script, "init", "site");
    const site = join(cwd, "site");
    writeFileSync(join(site, "profile.json"), JSON.stringify({ name: "Proof", tagline: "Hello", zh: "你好", th: "สวัสดี" }));
    writeFileSync(join(site, "public/cover.jpg"), Buffer.from([255, 216, 255, 217]));
    writeFileSync(
      join(site, "home.html"),
      '<!doctype html><html><head><title>Proof</title></head><body><header><h1>{{profile.name}}</h1><span data-locale></span></header><p data-intro>Hello</p>{{#hasEvents}}{{#events}}<a href="{{&actionHref}}">{{title}}</a>{{/events}}{{/hasEvents}}</body></html>',
    );
    node(script, "build", "site");
    const index = join(site, "dist/home.html");
    const html = readFileSync(index, "utf8");
    expect(html).toContain("<h1>Proof</h1>");
    expect(html).toContain("{{#hasEvents}}{{#events}}");
    expect(html).not.toContain("Sample");
    expect(html).toContain("สวัสดี");
    expect(html).toContain("./cover.jpg");
    const preview = readFileSync(join(site, "preview.html"), "utf8");
    expect(preview).toContain("<iframe");
    expect(preview).toContain("Sample workshop");
    expect(preview).toContain("Sample event 20");
    const files = () => JSON.parse(node(join(kit, "files.mjs"), "site/dist")) as { path: string }[];
    const built = files();
    expect(built[0]).toEqual({ path: "site/dist/home.html" });
    expect(built.map((f) => f.path).sort()).toEqual([
      "site/dist/cover.jpg",
      "site/dist/home.html",
      "site/dist/page.html",
      "site/dist/post.html",
      "site/dist/tag.html",
    ]);
    for (const tpl of ["home.html", "post.html", "page.html", "tag.html"]) {
      const tplText = readFileSync(join(site, "dist", tpl), "utf8");
      expect(tplText).toContain('data-lang-index="2"');
      expect(tplText).toContain('base="{{&site.basePath}}"');
    }
    const home = readFileSync(join(site, "home.html"), "utf8");
    writeFileSync(join(site, "home.html"), home.replace("</body>", '<section data-garden-portfolio="events" hidden></section></body>'));
    expect(() => node(script, "build", "site")).toThrow("{{#hasEvents}}");
    writeFileSync(join(site, "home.html"), home);
    const profile = JSON.parse(readFileSync(join(site, "profile.json"), "utf8"));
    const bind = (links: unknown[]) => {
      writeFileSync(join(site, "profile.json"), JSON.stringify({ ...profile, links }));
      node(script, "build", "site");
      return readFileSync(index, "utf8");
    };
    const links = [
      { label: "Invite", url: "speaker@example.org" },
      { label: "Bookings", url: "https://example.org/meet" },
    ];
    expect(() => bind(links)).toThrow(/links/i);
    const template = join(site, "home.html");
    writeFileSync(
      template,
      readFileSync(template, "utf8").replace("</body>", '{{#links}}<a href="{{url}}">{{label}}</a>{{/links}}</body>'),
    );
    const connected = bind(links);
    expect(connected).toContain('href="mailto:speaker@example.org"');
    expect(connected.replaceAll("&#x2F;", "/")).toContain('href="https://example.org/meet"');
    expect(bind([])).not.toContain("speaker@example.org");
    for (const url of ["javascript:void(0)", "https://speaker@example.org", "mailto:invalid", "mailto:a@example.org?bcc=b@example.org"]) {
      expect(() => bind([{ label: "Invite", url }])).toThrow(/contact/i);
    }
    expect(bind([])).not.toContain("speaker@example.org");
    const inputs = join(cwd, "inputs");
    mkdirSync(inputs);
    writeFileSync(join(inputs, "Selected-Garden.html"), html);
    writeFileSync(join(inputs, "garden-file-1-cover.jpg"), "selected image");
    writeFileSync(join(inputs, "private.jpg"), "unrelated attachment");
    const select = (path: string, entry = "/home.html") => {
      writeFileSync(
        join(inputs, "Selected-Garden.json"),
        JSON.stringify([
          { name: "Selected-Garden.html", path: entry },
          { name: "garden-file-1-cover.jpg", path },
        ]),
      );
      return node(join(kit, "files.mjs"), "--restore").trim();
    };
    const dir = select("/photos/cover.jpg");
    const revision = join(cwd, dir, "home.html");
    expect(readFileSync(revision, "utf8")).toBe(html);
    expect(readFileSync(join(cwd, dir, "photos/cover.jpg"), "utf8")).toBe("selected image");
    writeFileSync(revision, html.replace("Hello", "New text"));
    expect(JSON.parse(node(join(kit, "files.mjs"), dir))).toEqual([{ path: `${dir}/home.html` }, { path: `${dir}/photos/cover.jpg` }]);
    expect(readFileSync(join(inputs, "Selected-Garden.html"), "utf8")).toBe(html);
    expect(() => select("/../outside.jpg")).toThrow("Unexpected file");
    const plain = select("/cover.jpg", "/index.html");
    expect(JSON.parse(node(join(kit, "files.mjs"), plain))[0]).toEqual({ path: `${plain}/index.html` });
    writeFileSync(join(cwd, plain, "index.html"), '<button data-garden-portfolio="events" hidden></button>');
    expect(() => node(join(kit, "files.mjs"), plain)).toThrow("live templates");

    writeFileSync(index, html.replace("</head>", '<script src="https://example.test/x.js"></script></head>'));
    expect(files).toThrow("external-script");
    writeFileSync(index, html);
    writeFileSync(join(site, "dist/sources.md"), "Working notes");
    expect(files).toThrow("sources.md");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}, 20_000);
