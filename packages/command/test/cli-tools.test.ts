import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { s } from "@pol/app-kit";
import { type App, boot, compose, dump, type Layer } from "@pol/boot";
import { buildCliModules } from "@pol/bundle-cli/modules";
import { profiles } from "@pol/profiles";
import type { Context } from "cordis";
import { afterEach, describe, expect, test } from "vitest";
import { buildToolSchemas, parseCommandFlags } from "../src/args.ts";
import { type CliToolIo, CliToolsService } from "../src/cli-tools.ts";
import { AGENT_SUBS, HOST_AGENT_SUBS, HOST_SUBS, PASS_SUBS, renderCompletion } from "../src/completion.ts";

function localDeviceOverlay(dir: string): Layer {
  return {
    source: "test-local-device",
    patches: [
      { op: "disabled", id: "sync", disabled: true },
      { op: "disabled", id: "host", disabled: true },
      { op: "config", id: "node-storage", config: { dir } },
      { op: "config", id: "commands", config: { dir, city: "", local: true, target: "" } },
      { op: "config", id: "app-identity", config: { city: "", local: true, registerUpgrade: true } },
    ],
  };
}

function captureIo(): { readonly io: CliToolIo; readonly out: string[]; readonly err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
    },
  };
}

test("nested input and output choices follow the plugin schema", () => {
  const mode = s.doc(s.oneOf("draft", "live"), "Publication mode");
  const payload = s.object({ entries: s.array(s.object({ mode })) }).field;
  const [tool] = buildToolSchemas("example", { publish: { doc: "Publish entries", effect: "write", args: payload, ret: payload } });
  const field = { type: "string", description: "Publication mode", enum: ["draft", "live"] };
  const expected = { properties: { entries: { items: { properties: { mode: field } } } } };
  expect(tool?.inputSchema).toMatchObject(expected);
  expect(tool?.outputSchema).toMatchObject(expected);
  const input = { entries: [{ mode: "draft" }, { mode: "hidden" }] };
  expect(() => parseCommandFlags([], payload, input)).toThrow('Field "entries[1].mode" expects one of "draft", "live"');
  expect(parseCommandFlags(["--entries", '[{"mode":"live"}]'], payload)).toEqual({ entries: [{ mode: "live" }] });
});

describe("CliToolsService Cordis plugin", () => {
  const tempDirs: string[] = [];
  let app: App | undefined;

  const makeTempDir = (prefix: string): string => {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  };

  afterEach(async () => {
    await app?.dispose();
    app = undefined;
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test("profiles.cli, profiles.mcp, and profiles.daemon include cli-tools row and mount CliToolsService with all built-in tools", async () => {
    for (const profileName of ["cli", "mcp", "daemon"] as const) {
      const profileDump = dump(compose(profiles[profileName].layers));
      expect(profileDump).toContain("cli-tools  @pol/command/cli-tools");
    }

    const dir = makeTempDir("pol-cli-tools-");
    app = await boot(profiles.cli, [localDeviceOverlay(dir)], { modules: buildCliModules() });
    expect(app.ctx.cliTools).toBeInstanceOf(CliToolsService);

    const names = app.ctx.cliTools.list().map((entry) => entry.name);
    expect(names).toEqual(["host-agent", "svc", "host", "pass", "plugin", "completion", "config"]);
    for (const name of names) {
      const entry = app.ctx.cliTools.get(name);
      expect(entry?.name).toBe(name);
      expect(entry?.commands).toBeDefined();
      expect(Object.keys(entry?.commands ?? {}).length).toBeGreaterThan(0);
      const viaCommands = await app.ctx.commands.commandsOf(name);
      expect(viaCommands).toBe(entry?.commands);
    }

    const hostCmds = await app.ctx.commands.commandsOf("host");
    const configIo = captureIo();
    expect(await app.ctx.cliTools.run("config", ["set", "local", "true", "--dry-run"], configIo.io)).toBe(0);
    expect(await (await app.ctx.commands.commandsOf("config"))?.list?.run({})).toEqual({ ok: true, data: {} });
    expect(await app.ctx.cliTools.run("config", ["set", "local", "true"], configIo.io)).toBe(0);
    expect(await (await app.ctx.commands.commandsOf("config"))?.list?.run({})).toEqual({ ok: true, data: { local: true } });
    expect(await app.ctx.cliTools.run("config", ["set", "local", "false", "--dir", join(dir, "other")], configIo.io)).toBe(1);
    expect(Boolean(hostCmds?.restore?.confirm)).toBe(true);
    expect(Boolean(hostCmds?.push?.confirm)).toBe(true);

    const unknownCap = captureIo();
    expect(await app.ctx.cliTools.run("nonexistent", [], unknownCap.io)).toBe(2);
    expect(unknownCap.err.join("\n")).toContain('unknown CLI tool "nonexistent"');
  }, 15_000);

  test("dynamic register() attaches to caller fiber and cleans up on fiber unload", async () => {
    const dir = makeTempDir("pol-cli-tools-dyn-");
    app = await boot(profiles.cli, [localDeviceOverlay(dir)], { modules: buildCliModules() });

    const fiber = app.ctx.plugin({
      name: "test-custom-tool",
      inject: ["cliTools"],
      apply(ctx: Context): void {
        ctx.cliTools.register({
          name: "echo-tool",
          summary: "Echo arguments back",
          run(argv, io) {
            io?.stdout(`echo:${argv.join(",")}`);
            return 0;
          },
        });
      },
    });
    await fiber;

    expect(app.ctx.cliTools.get("echo-tool")?.summary).toBe("Echo arguments back");
    const runCap = captureIo();
    expect(await app.ctx.cliTools.run("echo-tool", ["hello", "world"], runCap.io)).toBe(0);
    expect(runCap.out).toEqual(["echo:hello,world"]);

    await fiber.dispose();
    expect(app.ctx.cliTools.get("echo-tool")).toBeUndefined();
    expect(app.ctx.cliTools.list().map((entry) => entry.name)).toEqual([
      "host-agent",
      "svc",
      "host",
      "pass",
      "plugin",
      "completion",
      "config",
    ]);
  }, 15_000);

  test("executes host status and completion zsh through ctx.cliTools.run with commandCatalog and new global flags", async () => {
    const dir = makeTempDir("pol-cli-tools-run-");
    const hostDir = join(dir, "host-data");
    mkdirSync(hostDir, { recursive: true });

    app = await boot(profiles.cli, [localDeviceOverlay(dir)], { modules: buildCliModules() });

    const hostCap = captureIo();
    const hostCode = await app.ctx.cliTools.run("host", ["status", "--dir", hostDir, "--json"], hostCap.io);
    expect(hostCode, hostCap.err.join("\n")).toBe(0);
    const hostParsed = JSON.parse(hostCap.out[0] ?? "{}") as {
      readonly ok: boolean;
      readonly data: { readonly dir: string; readonly dbExists: boolean; readonly cityKeyExists: boolean };
    };
    expect(hostParsed.ok).toBe(true);
    expect(hostParsed.data.dir).toBe(hostDir);
    expect(hostParsed.data.dbExists).toBe(false);
    expect(hostParsed.data.cityKeyExists).toBe(false);

    const zshCap = captureIo();
    const zshCode = await app.ctx.cliTools.run("completion", ["zsh"], zshCap.io);
    expect(zshCode, zshCap.err.join("\n")).toBe(0);
    const zshScript = zshCap.out.join("\n");
    expect(zshScript).toContain("#compdef pol");
    expect(zshScript).toContain("'notes:");
    expect(zshScript).toContain("'identity:");
    expect(zshScript).toContain("'--out'");
    expect(zshScript).toContain("'--no-local'");
    expect(zshScript).toContain("'--no-daemon'");

    for (const shell of ["bash", "zsh", "fish"] as const) {
      const rendered = renderCompletion(shell);
      const flags =
        shell === "fish" ? ["'out'", "'cursor'", "'no-local'", "'no-daemon'"] : ["--out", "--cursor", "--no-local", "--no-daemon"];
      for (const flag of flags) {
        expect(rendered).toContain(flag);
      }
      for (const sub of HOST_SUBS) expect(rendered).toContain(sub);
      for (const sub of PASS_SUBS) expect(rendered).toContain(sub);
      for (const sub of HOST_AGENT_SUBS) expect(rendered).toContain(sub);
      for (const sub of AGENT_SUBS) expect(rendered).toContain(sub);
    }
  }, 15_000);
});
