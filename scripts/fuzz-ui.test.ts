import { resolve } from "node:path";
import { compose } from "@pol/boot";
import { describe, expect, it } from "vitest";
import { profiles } from "../apps/cli/src/profiles.ts";
import { buildBombadilArgs, buildDevPatchLayer, parseFuzzUiArgs } from "./fuzz-ui.ts";

describe("fuzz-ui runner configuration", () => {
  it("parses default options and CLI overrides cleanly", () => {
    const defaults = parseFuzzUiArgs([]);
    expect(defaults).toEqual({
      url: undefined,
      timeLimit: "30s",
      specFile: "scripts/bombadil-ui.ts",
      headless: true,
      exitOnViolation: true,
      outputPath: undefined,
      extraArgs: [],
    });

    const custom = parseFuzzUiArgs([
      "--url",
      "http://localhost:4102",
      "--time-limit",
      "10s",
      "--headed",
      "--keep-going",
      "--output-path",
      "/tmp/trace.bin",
      "--",
      "--no-sandbox",
    ]);
    expect(custom).toEqual({
      url: "http://localhost:4102",
      timeLimit: "10s",
      specFile: "scripts/bombadil-ui.ts",
      headless: false,
      exitOnViolation: false,
      outputPath: "/tmp/trace.bin",
      extraArgs: ["--no-sandbox"],
    });
  });

  it("composes a valid dev profile overlay without dangling row IDs", () => {
    const patch = buildDevPatchLayer("/tmp/pol-fuzz-test", {
      hostPort: 14100,
      dirPort: 14101,
      webPort: 14102,
    });
    const composed = compose([...profiles.dev.layers, patch]);
    expect(composed.warnings).toEqual([]);
    const byId = new Map(composed.rows.map((row) => [row.id, row.config]));
    expect(byId.get("http")).toMatchObject({ port: 14100, hostname: "127.0.0.1" });
    expect(byId.get("devdir")).toMatchObject({
      port: 14101,
      hostname: "127.0.0.1",
      file: "/tmp/pol-fuzz-test/directory.jsonl",
    });
    expect(byId.get("did")).toMatchObject({
      data: "/tmp/pol-fuzz-test",
      directory: "http://127.0.0.1:14101",
      dev: true,
    });
    expect(byId.get("records")).toMatchObject({ data: "/tmp/pol-fuzz-test" });
    expect(byId.get("auth")).toMatchObject({ loginPage: "http://localhost:14102/login" });
    expect(byId.get("cities")).toMatchObject({
      keyFile: "/tmp/pol-fuzz-test/city.json",
      endpoint: "http://localhost:14102",
      admit: "open",
    });
  });

  it("builds bombadil browser test arguments with resolved specification path", () => {
    const options = parseFuzzUiArgs(["--time-limit", "15s", "--output-path", "/tmp/pol.bin"]);
    const args = buildBombadilArgs("/repo/pol", "http://localhost:4102", options);
    expect(args).toEqual([
      "browser",
      "test",
      "--headless",
      "--exit-on-violation",
      "--time-limit",
      "15s",
      "--output-path",
      "/tmp/pol.bin",
      "--output-path-overwrite",
      "http://localhost:4102",
      resolve("/repo/pol", "scripts/bombadil-ui.ts"),
    ]);
  });
});
