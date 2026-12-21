import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

const cli = resolve(import.meta.dirname, "..");
const main = join(cli, "src/main.ts");
let dir: string;

function run(args: readonly string[], input?: string) {
  return spawnSync(process.execPath, [main, ...args], {
    encoding: "utf8",
    env: { ...process.env, HOME: dir, XDG_DATA_HOME: dir },
    input: input ?? "",
  });
}

describe("CLI discovery", () => {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pol-discovery-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function makeWorkspace(file: string) {
    const root = join(dir, "apps/cli");
    const wrapper = join(root, "bin/pol.mjs");
    const source = join(root, "src/main.ts");
    const built = join(root, "dist/pol.mjs");
    const dependency = join(dir, file);
    for (const path of [wrapper, source, built, dependency]) mkdirSync(dirname(path), { recursive: true });
    copyFileSync(join(cli, "bin/pol.mjs"), wrapper);
    writeFileSync(source, 'console.log("source");');
    writeFileSync(built, 'console.log("built");');
    writeFileSync(dependency, "");
    utimesSync(source, 1, 1);
    utimesSync(dependency, 1, 1);
    utimesSync(built, 2, 2);
    const launch = () => spawnSync(process.execPath, [wrapper], { encoding: "utf8", cwd: dir }).stdout.trim();
    return { dependency, launch, manifest: join(root, "dist/inputs.json") };
  }

  test.each([
    "market/events/src/commands.ts",
    "packages/app-identity/src/model.ts",
    "packages/device/src/keys.ts",
    "market/demo/package.json",
  ])("launcher prefers source after %s changes", (file) => {
    const { dependency, launch } = makeWorkspace(file);
    expect(launch()).toBe("built");
    utimesSync(dependency, 3, 3);
    expect(launch()).toBe("source");
  });

  test("launcher checks only recorded dependencies and treats a missing input as stale", () => {
    const { dependency, launch, manifest } = makeWorkspace("packages/unrelated/src/client.ts");
    const inputs = ["apps/cli/src/main.ts"];
    writeFileSync(manifest, JSON.stringify(inputs));
    utimesSync(dependency, 3, 3);
    expect(launch()).toBe("built");
    writeFileSync(manifest, JSON.stringify([...inputs, "market/removed/src/commands.ts"]));
    expect(launch()).toBe("source");
  });

  test("routes global flags before the app and retains dry-run and JSON mode", () => {
    const leading = run(["--json", "--local", "--dir", dir, "--dry-run", "notes", "write", "--text", "hello"]);
    const trailing = run(["notes", "write", "--text", "hello", "--local", "--dir", dir, "--dry-run", "--json"]);
    expect(leading.status, leading.stderr || leading.stdout).toBe(0);
    expect(JSON.parse(leading.stdout)).toEqual(JSON.parse(trailing.stdout));
    const notes = run(["--json", "--local", `--dir=${dir}`, "notes", "list"]);
    expect(notes.status, notes.stderr || notes.stdout).toBe(0);
    expect(JSON.parse(notes.stdout)).toMatchObject({ ok: true, data: { notes: [] } });
    const version = run(["--json", "--version"]);
    expect(version.status, version.stderr).toBe(0);
    expect(JSON.parse(version.stdout)).toMatchObject({ name: "pol" });
    const config = run(["--dir", dir, "--json", "config", "list"]);
    expect(config.status, config.stderr || config.stdout).toBe(0);
    expect(JSON.parse(config.stdout)).toMatchObject({ ok: true });
  }, 15_000);

  test.each(["--dir", "--city"])("catalog and schema reject a missing %s value before another option", (flag) => {
    for (const mode of ["--list", "--schema", "--help"]) {
      const result = run([mode, flag, "--json"]);
      expect(result.status).toBe(2);
      expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, error: { messageKey: `${flag} requires a value` } });
    }
  });

  test("completes commands and options using the current command schema", () => {
    const candidates = (...words: string[]) => {
      const result = run(["completion", "--candidates"], words.join("\0"));
      expect(result.status, result.stderr).toBe(0);
      return result.stdout.trim().split("\n");
    };
    expect(candidates("notes")).toContain("write");
    expect(candidates("--dir", dir, "--json", "notes", "write")).toContain("--text");
    expect(candidates("events", "saveRules")).toEqual(expect.arrayContaining(["--live", "--no-live"]));
    const edit = candidates("events", "update");
    expect(edit).toContain("--cap");
    expect(edit).not.toContain("--live");
    expect(edit).not.toContain("--no-live");
    expect(candidates("events", "list")).toContain("--arg-cursor");
    expect(candidates("hall", "switch")).toContain("--arg-city");
    expect(candidates("events", "saveRules", "--")).not.toContain("--live");
  }, 15_000);

  test.for(["bash", "zsh", "fish"] as const)(
    "generated %s script completes options in the shell",
    { timeout: 15_000 },
    (shell, { skip }) => {
      const completion = run(["completion", shell]);
      expect(completion.status, completion.stderr).toBe(0);
      const setup = {
        bash: 'pol() { "$NODE" "$POL" "$@"; }',
        zsh: `pol() { "$NODE" "$POL" "$@"; }
compdef() { :; }
_describe() { :; }
compadd() { printf "%s\\n" "$@"; }`,
        fish: 'function pol; "$NODE" "$POL" $argv; end',
      };
      const invoke = {
        bash: `COMP_WORDS=(pol notes write --te); COMP_CWORD=3; _pol_completions; printf "%s\\n" "\${COMPREPLY[@]}"`,
        zsh: "words=(pol notes write --te); CURRENT=4; _pol",
        fish: 'complete -C "pol notes write --te"',
      };
      const script = [setup[shell], completion.stdout, invoke[shell]].join("\n");
      const result = spawnSync(shell, [shell === "fish" ? "--no-config" : shell === "zsh" ? "-f" : "--norc", "-c", script], {
        encoding: "utf8",
        env: { ...process.env, NODE: process.execPath, POL: main, HOME: dir, XDG_DATA_HOME: dir },
      });
      if (result.error && "code" in result.error && result.error.code === "ENOENT") return skip(`${shell} is unavailable`);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain("--text");
    },
  );
});
