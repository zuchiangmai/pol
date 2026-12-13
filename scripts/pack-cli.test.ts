import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeAll, expect, test } from "vitest";
import { collectReachableChunks, packCli, resolveBundleDependencies, runPackCli } from "./pack-cli.ts";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const POL_BIN = join(REPO_ROOT, "apps", "cli", "dist", "pol.mjs");
const CLI_PKG = JSON.parse(readFileSync(join(REPO_ROOT, "apps", "cli", "package.json"), "utf8")) as {
  readonly version: string;
};

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function nodePathEnv(): NodeJS.ProcessEnv {
  const nodeBin = dirname(process.execPath);
  const pathSep = process.platform === "win32" ? ";" : ":";
  const current = process.env.PATH ?? "";
  return {
    ...process.env,
    PATH: current === "" ? nodeBin : `${nodeBin}${pathSep}${current}`,
  };
}

beforeAll(() => {
  if (!existsSync(POL_BIN)) {
    const binName = process.platform === "win32" ? "rolldown.cmd" : "rolldown";
    execFileSync(join(REPO_ROOT, "node_modules", ".bin", binName), ["-c", "apps/cli/rolldown.config.mjs"], {
      cwd: REPO_ROOT,
      env: nodePathEnv(),
      stdio: "pipe",
    });
  }
});

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

test("packCli stages a clean standalone package, creates a release tarball, and runs outside the monorepo with zero node_modules", () => {
  const stageDir = join(makeTempDir("pol-pack-stage-"), "pkg");
  const result = packCli({
    repoRoot: REPO_ROOT,
    outDir: stageDir,
    tarball: true,
    skipBuild: true,
  });

  expect(result.ok).toBe(true);
  expect(result.name).toBe("@zuchiangmai/pol");
  expect(result.version).toBe(CLI_PKG.version);
  expect(result.outDir).toBe(stageDir);
  expect(result.entry).toBe(join(stageDir, "pol.mjs"));
  expect(result.filesCount).toBeGreaterThanOrEqual(4);
  expect(result.totalBytes).toBeGreaterThan(0);
  expect(result.tarball).toBe(join(stageDir, `zuchiangmai-pol-${CLI_PKG.version}.tgz`));
  expect(result.tarballBytes).toBeGreaterThan(0);

  const stagedManifest = JSON.parse(readFileSync(join(stageDir, "package.json"), "utf8")) as Record<string, unknown>;
  expect(stagedManifest.name).toBe("@zuchiangmai/pol");
  expect(stagedManifest.version).toBe(CLI_PKG.version);
  expect(stagedManifest.type).toBe("module");
  expect(stagedManifest.license).toBe("MIT");
  expect(stagedManifest.private).toBeUndefined();
  expect(stagedManifest.bin).toEqual({ pol: "./pol.mjs" });
  expect(stagedManifest.files).toEqual(["pol.mjs", "chunks", "README.md"]);
  expect(stagedManifest.engines).toEqual({ node: ">=22.5.0" });

  for (const section of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
    const deps = stagedManifest[section] as Record<string, string> | undefined;
    if (!deps) continue;
    for (const [depName, depVer] of Object.entries(deps)) {
      expect(depName.startsWith("@pol/")).toBe(false);
      expect(depName.startsWith("@pol-market/")).toBe(false);
      expect(depVer).not.toBe("*");
      expect(depVer.startsWith("workspace:")).toBe(false);
    }
  }

  const entrySource = readFileSync(result.entry, "utf8");
  expect(entrySource.startsWith("#!/usr/bin/env node")).toBe(true);
  if (process.platform !== "win32") {
    expect(statSync(result.entry).mode & 0o111).not.toBe(0);
  }

  const readme = readFileSync(join(stageDir, "README.md"), "utf8");
  expect(readme).toContain("npx @zuchiangmai/pol --help");
  expect(readme).toContain("npm install --global");
  expect(readme).toContain("pol tui --local");
  expect(readme).toContain("pol --list");
  expect(readme).toContain("pol daemon start --local");
  expect(readme).toContain("pol daemon stop");
  expect(readme).toContain("pol mcp");

  const extractRoot = makeTempDir("pol-standalone-run-");
  execFileSync("tar", ["-xzf", result.tarball ?? "", "-C", extractRoot], { stdio: "pipe" });

  const extractedPkgDir = join(extractRoot, "package");
  expect(existsSync(join(extractRoot, "node_modules"))).toBe(false);
  expect(existsSync(join(extractedPkgDir, "node_modules"))).toBe(false);

  const standaloneBin = "./pol.mjs";
  const runStandalone = (args: readonly string[]) =>
    spawnSync(standaloneBin, [...args], {
      cwd: extractedPkgDir,
      encoding: "utf8",
      env: nodePathEnv(),
      maxBuffer: 10 * 1024 * 1024,
    });

  const versionRes = runStandalone(["--version", "--json"]);
  expect(versionRes.status, versionRes.stderr).toBe(0);
  expect(JSON.parse(versionRes.stdout)).toEqual({
    name: "pol",
    version: CLI_PKG.version,
  });

  const listRes = runStandalone(["--list", "--json"]);
  expect(listRes.status, listRes.stderr).toBe(0);
  const listedPayload = JSON.parse(listRes.stdout) as { readonly apps: readonly { readonly app: string }[] };
  expect(Array.isArray(listedPayload.apps)).toBe(true);
  expect(listedPayload.apps.some((entry) => entry.app === "notes")).toBe(true);

  const localDataDir = join(makeTempDir("pol-standalone-data-"), "local");
  const createIdRes = runStandalone(["identity", "create", "--name", "alice", "--local", "--dir", localDataDir, "--json"]);
  expect(createIdRes.status, createIdRes.stderr || createIdRes.stdout).toBe(0);
  expect((JSON.parse(createIdRes.stdout) as { readonly ok: boolean }).ok).toBe(true);

  const writeRes = runStandalone(["notes", "write", "--text", "standalone", "--local", "--dir", localDataDir, "--json"]);
  expect(writeRes.status, writeRes.stderr || writeRes.stdout).toBe(0);
  const writeJson = JSON.parse(writeRes.stdout) as { readonly ok: boolean };
  expect(writeJson.ok).toBe(true);

  const notesListRes = runStandalone(["notes", "list", "--local", "--dir", localDataDir, "--json"]);
  expect(notesListRes.status, notesListRes.stderr || notesListRes.stdout).toBe(0);
  expect(notesListRes.stdout).toContain("standalone");
  const notesListJson = JSON.parse(notesListRes.stdout) as {
    readonly ok: boolean;
    readonly data: { readonly notes: readonly { readonly text?: string }[] };
  };
  expect(notesListJson.ok).toBe(true);
  expect(notesListJson.data.notes[0]?.text).toBe("standalone");
}, 30_000);

test("runPackCli supports --help, custom --tarball path, --json, reachable chunk pruning, and dependency pin checks", () => {
  const helpOut: string[] = [];
  expect(runPackCli(["--help"], { stdout: (l) => helpOut.push(l), stderr: () => {} })).toBe(0);
  expect(helpOut.join("\n")).toContain("--out-dir <path>");
  expect(helpOut.join("\n")).toContain("--tarball");

  const badOut: string[] = [];
  expect(runPackCli(["--unknown-flag", "--json"], { stdout: (l) => badOut.push(l), stderr: () => {} })).toBe(2);
  expect(JSON.parse(badOut[0] ?? "{}")).toMatchObject({ ok: false });

  const customDir = makeTempDir("pol-pack-cli-args-");
  const outDir = join(customDir, "staged");
  const customTarball = join(customDir, "artifacts", "custom-pol.tgz");
  const jsonLines: string[] = [];
  const exitCode = runPackCli(["--out-dir", outDir, "--tarball", customTarball, "--skip-build", "--json"], {
    stdout: (l) => jsonLines.push(l),
    stderr: () => {},
  });
  expect(exitCode).toBe(0);
  const parsed = JSON.parse(jsonLines[0] ?? "{}") as {
    readonly ok: boolean;
    readonly tarball: string;
    readonly tarballBytes: number;
  };
  expect(parsed.ok).toBe(true);
  expect(parsed.tarball).toBe(customTarball);
  expect(existsSync(customTarball)).toBe(true);
  expect(parsed.tarballBytes).toBe(statSync(customTarball).size);

  const synthDir = makeTempDir("pol-pack-deps-");
  mkdirSync(synthDir, { recursive: true });
  const pureBuiltin = join(synthDir, "builtin.mjs");
  writeFileSync(pureBuiltin, 'import { readFileSync } from "node:fs";\nimport Module from "module";\nconsole.log(readFileSync, Module);\n');
  expect(resolveBundleDependencies(REPO_ROOT, [pureBuiltin])).toEqual({});

  const externalWasm = join(synthDir, "wasm.mjs");
  writeFileSync(externalWasm, 'import init from "@aztec/sqlite3mc-wasm";\nconsole.log(init);\n');
  const wasmDeps = resolveBundleDependencies(REPO_ROOT, [externalWasm]);
  expect(wasmDeps["@aztec/sqlite3mc-wasm"]).toBeDefined();
  expect(wasmDeps["@aztec/sqlite3mc-wasm"]).not.toBe("*");

  const leakedWorkspace = join(synthDir, "leaked.mjs");
  writeFileSync(leakedWorkspace, 'import { Cid } from "@pol/zu";\nconsole.log(Cid);\n');
  expect(() => resolveBundleDependencies(REPO_ROOT, [leakedWorkspace])).toThrow('unbundled workspace package "@pol/zu"');

  const synthDist = makeTempDir("pol-pack-reachable-");
  mkdirSync(join(synthDist, "chunks"), { recursive: true });
  writeFileSync(
    join(synthDist, "pol.mjs"),
    'import "./chunks/live-a.mjs";\nconst load = () => import("./chunks/live-b.mjs");\nvoid load;\n',
  );
  writeFileSync(join(synthDist, "chunks", "live-a.mjs"), 'import "./live-c.mjs";\n');
  writeFileSync(join(synthDist, "chunks", "live-b.mjs"), "export const b = 2;\n");
  writeFileSync(join(synthDist, "chunks", "live-c.mjs"), "export const c = 3;\n");
  writeFileSync(join(synthDist, "chunks", "stale-orphan.mjs"), "export const stale = true;\n");
  expect(collectReachableChunks(join(synthDist, "pol.mjs"), synthDist)).toEqual(["live-a.mjs", "live-b.mjs", "live-c.mjs"]);
}, 30_000);
