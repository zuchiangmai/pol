import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ARCHIVE_TOLERATED_ERRORS,
  BOOT_CLAIM_STALE_MS,
  batchesOf,
  CACHE_DIRECTORY_SIGNATURE,
  damageRecovery,
  displayBotWorkspacePath,
  EXECUTION_LEASE_MS,
  FIND_ENTRY_FORMAT,
  failedProvision,
  failedReplacementState,
  grepLineEndings,
  isAbandonedLifecycleClaim,
  isLiveSuspending,
  isTaggedCacheDirectory,
  LocalAgentHomeStore,
  needsWorkspaceRestore,
  normalizeWorkspacePath,
  outsideWorkspaceHome,
  PORTABLE_TRANSFER_BATCH_BYTES,
  PortableFileBatcher,
  parseFindEntries,
  provisionRollback,
  REDACTED_MARKER,
  redactAgentCommandResult,
  redactSecrets,
  redactSecretsAfter,
  redactShellStreams,
  resolveBotUploadPath,
  resolveBotWorkspaceCwd,
  resolveBotWorkspacePath,
  shellQuote,
  shouldSkipPortableWorkspaceFile,
  teamBotWorkspaceDirectory,
  WORKSPACE_SAVE_LIMITS,
  WorkspacePathError,
  workspaceCwd,
  workspacePath,
  workspaceSaveLimits,
  writePortableFilesInBatches,
} from "../src/index.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "rakazo-computer-test-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("rakazo-computer path mapping and containment", () => {
  it("maps team bot relative, shared, and explicit root paths cleanly", () => {
    expect(teamBotWorkspaceDirectory("bot-a")).toBe("bots/bot-a");
    expect(resolveBotWorkspacePath("team", "bot-a", "note.txt")).toBe("bots/bot-a/note.txt");
    expect(resolveBotWorkspacePath("team", "bot-a", "shared/hello.txt")).toBe("shared/hello.txt");
    expect(resolveBotWorkspacePath("team", "bot-a", "bots/bot-b/other.txt")).toBe(
      "bots/bot-b/other.txt",
    );
    expect(resolveBotWorkspacePath("team", "bot-a", "/shared/top.txt")).toBe("shared/top.txt");
    expect(resolveBotWorkspacePath("team", "bot-a", "~/draft.md")).toBe("draft.md");
    expect(resolveBotWorkspacePath("team", "bot-a", "/home/rakazo/draft.md")).toBe("draft.md");
    expect(resolveBotWorkspacePath("dedicated", "bot-a", "note.txt")).toBe("note.txt");
  });

  it("resolves team and dedicated cwd with traversal protection", () => {
    expect(resolveBotWorkspaceCwd("team", "bot-a", undefined)).toBe("bots/bot-a");
    expect(resolveBotWorkspaceCwd("team", "bot-a", ".")).toBe("bots/bot-a");
    expect(resolveBotWorkspaceCwd("team", "bot-a", "subdir")).toBe("bots/bot-a/subdir");
    expect(resolveBotWorkspaceCwd("team", "bot-a", "shared/data")).toBe("shared/data");
    expect(resolveBotWorkspaceCwd("team", "bot-a", "/workspace/bots/bot-a")).toBe(
      "/workspace/bots/bot-a",
    );
    expect(resolveBotWorkspaceCwd("dedicated", "bot-a", "~/work")).toBe("work");
    expect(workspaceCwd("/workspace", ".")).toBe("/workspace");
    expect(workspaceCwd("/workspace", "/home/rakazo/sub")).toBe("/workspace/sub");
    expect(workspacePath("/workspace", "/workspace/bots/a/x.txt")).toBe(
      "/workspace/bots/a/x.txt",
    );
    expect(() => normalizeWorkspacePath("../etc/passwd")).toThrow(WorkspacePathError);
    expect(() => resolveBotWorkspacePath("team", "bot-a", "shared/../../secret")).toThrow(
      WorkspacePathError,
    );
  });

  it("restricts bot uploads to bot home or shared and formats display paths", () => {
    expect(resolveBotUploadPath("team", "bot-a", "report.pdf")).toBe("bots/bot-a/report.pdf");
    expect(resolveBotUploadPath("team", "bot-a", "shared/data.csv")).toBe("shared/data.csv");
    expect(() => resolveBotUploadPath("team", "bot-a", "bots/bot-b/secret.txt")).toThrow(
      WorkspacePathError,
    );
    expect(() => resolveBotUploadPath("team", "bot-a", "/etc/hosts")).toThrow(WorkspacePathError);

    expect(displayBotWorkspacePath("team", "bot-a", "note.txt", "bots/bot-a/note.txt")).toBe(
      "note.txt",
    );
    expect(
      displayBotWorkspacePath("team", "bot-a", "shared/hello.txt", "shared/hello.txt"),
    ).toBe("shared/hello.txt");
    expect(outsideWorkspaceHome("/tmp/file.txt")).toBe(true);
    expect(outsideWorkspaceHome("~/file.txt")).toBe(false);
    expect(shellQuote("it's clean")).toBe("'it'\"'\"'s clean'");
  });
});

describe("rakazo-computer workspace save policy", () => {
  it("skips package caches, logs, and browser cache directories", () => {
    expect(shouldSkipPortableWorkspaceFile("node_modules/pkg/index.js", false)).toBe(true);
    expect(shouldSkipPortableWorkspaceFile("bots/bot-a/.venv", true)).toBe(true);
    expect(shouldSkipPortableWorkspaceFile("bots/bot-a/__pycache__/a.pyc", false)).toBe(true);
    expect(shouldSkipPortableWorkspaceFile(".next/static/chunk.js", false)).toBe(true);
    expect(shouldSkipPortableWorkspaceFile(".turbo/cache", true)).toBe(true);
    expect(shouldSkipPortableWorkspaceFile(".cache/uv/wheel", false)).toBe(true);
    expect(shouldSkipPortableWorkspaceFile("app/debug.log", false)).toBe(true);
    expect(shouldSkipPortableWorkspaceFile("app/debug.log", true)).toBe(false);
    expect(shouldSkipPortableWorkspaceFile(".browser-profiles/p1/Cache/data_0", false)).toBe(true);
    expect(shouldSkipPortableWorkspaceFile("bots/bot-a/note.txt", false)).toBe(false);
    expect(shouldSkipPortableWorkspaceFile("shared/hello.txt", false)).toBe(false);
  });

  it("validates workspace save limits and CACHEDIR.TAG detection", async () => {
    expect(workspaceSaveLimits()).toEqual(WORKSPACE_SAVE_LIMITS);
    expect(workspaceSaveLimits({ WORKSPACE_SAVE_MAX_GB: "2.5" }).maxBytes).toBe(
      Math.floor(2.5 * 1024 ** 3),
    );
    expect(() => workspaceSaveLimits({ WORKSPACE_SAVE_MAX_GB: "0" })).toThrow();
    expect(() => workspaceSaveLimits({ WORKSPACE_SAVE_MAX_GB: "101" })).toThrow();

    const dir = makeTempDir("rakazo-cache-tag-");
    const tagged = path.join(dir, "tagged");
    const untagged = path.join(dir, "untagged");
    mkdirSync(tagged);
    mkdirSync(untagged);
    writeFileSync(path.join(tagged, "CACHEDIR.TAG"), `${CACHE_DIRECTORY_SIGNATURE}\n# test\n`);
    writeFileSync(path.join(untagged, "CACHEDIR.TAG"), "not a valid signature\n");

    expect(await isTaggedCacheDirectory(tagged)).toBe(true);
    expect(await isTaggedCacheDirectory(untagged)).toBe(false);
  });
});

describe("rakazo-computer find parsing and portable file batching", () => {
  it("parses NUL-delimited find entries and validates malformed inputs", () => {
    expect(FIND_ENTRY_FORMAT).toBe("%P\\0%y\\0%s\\0%m\\0");
    const parsed = parseFindEntries(
      "bots/a/run.sh\x00f\x00128\x00755\x00bots/a/dir\x00d\x004096\x00700\x00",
    );
    expect(parsed).toEqual([
      { path: "bots/a/run.sh", type: "f", size: 128, mode: 0o755 },
      { path: "bots/a/dir", type: "d", size: 4096, mode: 0o700 },
    ]);
    expect(() => parseFindEntries("bad\x00f\x00notnum\x00644\x00")).toThrow("malformed file listing");
    expect(ARCHIVE_TOLERATED_ERRORS.length).toBeGreaterThan(0);
    expect(grepLineEndings(["No such file or directory"])).toContain("-e ");
  });

  it("batches files by maxFiles and byte budget and filters skipped workspace files", async () => {
    const oversized = PORTABLE_TRANSFER_BATCH_BYTES - 10;
    const batches = [
      ...batchesOf(
        [
          { name: "a", bytes: 20 },
          { name: "b", bytes: oversized },
          { name: "c", bytes: 5 },
        ],
        2,
        (item) => item.bytes,
      ),
    ];
    expect(batches).toHaveLength(2);
    expect(batches[0]?.map((item) => item.name)).toEqual(["a"]);
    expect(batches[1]?.map((item) => item.name)).toEqual(["b", "c"]);

    const batcher = new PortableFileBatcher<number>(1, (n) => n);
    expect(batcher.add(10)).toBeUndefined();
    expect(batcher.add(20)).toEqual([10]);
    expect(batcher.take()).toEqual([20]);

    const written: string[][] = [];
    async function* incoming() {
      yield { path: "shared/keep.txt", content: Buffer.from("ok") };
      yield { path: "node_modules/drop/x.js", content: Buffer.from("skip") };
      yield { path: "bots/bot-a/note.txt", content: Buffer.from("hi") };
      yield { path: "debug.log", content: Buffer.from("skip") };
    }
    await writePortableFilesInBatches(incoming(), 10, async (batch) => {
      written.push(batch.map((file) => file.path));
    });
    expect(written).toEqual([["shared/keep.txt", "bots/bot-a/note.txt"]]);
  });
});

describe("rakazo-computer recovery state machine and leases", () => {
  it("evaluates recovery, rollback, restore, and abandoned lease helpers", () => {
    const t1 = new Date(1_000);
    const t2 = new Date(2_000);
    expect(
      damageRecovery({ homeRevisionAt: t1, autoRecoveredAt: null }, {
        id: "c1",
        botId: "b1",
        kind: "exe",
        providerRef: "vm-1",
        fresh: true,
      }),
    ).toBe("destroy");
    expect(
      damageRecovery({ homeRevisionAt: t1, autoRecoveredAt: t2 }, {
        id: "c1",
        botId: "b1",
        kind: "exe",
        providerRef: "vm-1",
      }),
    ).toBe("quarantine");

    expect(
      provisionRollback(
        { id: "c1", botId: "b1", kind: "exe", providerRef: "vm-1", fresh: false },
        true,
        false,
      ),
    ).toBeUndefined();

    expect(
      needsWorkspaceRestore(
        { providerRef: "vm-1", kind: "exe", restorePending: false },
        { id: "c1", botId: "b1", kind: "exe", providerRef: "vm-2" },
        false,
      ),
    ).toBe(true);

    const failed = failedProvision(
      { state: "stopped", providerRef: "vm-1", kind: "exe", restorePending: false },
      {
        provisioned: { id: "c1", botId: "b1", kind: "exe", providerRef: "vm-1", fresh: false },
        reconnecting: false,
        pendingRevoke: false,
        incomplete: true,
        damaged: true,
        unsafeStop: true,
        rollbackFailed: false,
        reclaimed: false,
      },
    );
    expect(failed.data.state).toBe("quarantined");
    expect(failed.data.restorePending).toBe(true);
    expect(failedReplacementState("running", "saving", false)).toBe("running");
    expect(failedReplacementState("running", "stopped", false)).toBeUndefined();

    const now = 1_000_000;
    expect(EXECUTION_LEASE_MS).toBe(300_000);
    expect(BOOT_CLAIM_STALE_MS).toBe(EXECUTION_LEASE_MS);
    expect(isAbandonedLifecycleClaim(new Date(now - EXECUTION_LEASE_MS), now)).toBe(true);
    expect(isAbandonedLifecycleClaim(new Date(now - 10_000), now)).toBe(false);
    expect(isLiveSuspending({ state: "suspending", updatedAt: new Date(Date.now() - 1000) })).toBe(
      true,
    );
  });
});

describe("rakazo-computer redaction and atomic LocalAgentHomeStore", () => {
  it("redacts secrets within text, across breaks, and spanning stdout/stderr boundaries", () => {
    const secret = "sk-live-secret-token-1234";
    expect(redactSecrets(`token=${secret}!`, [secret])).toBe(`token=${REDACTED_MARKER}!`);
    expect(redactSecretsAfter("prefix sk-live-", "secret-token-1234 done", [secret])).toBe(
      `${REDACTED_MARKER} done`,
    );

    const split = redactShellStreams(
      { stdout: "key=sk-live-secret-", stderr: "token-1234\nnext" },
      [secret],
    );
    expect(split.stdout).toBe(`key=${REDACTED_MARKER}`);
    expect(split.stderr).toBe("\nnext");

    const withheld = redactShellStreams(
      { stdout: "partial sk-live-sec", stderr: "ret-prefix" },
      [secret],
      { withholdPartial: true },
    );
    expect(withheld.stdout).toBe("partial ");

    const cmd = redactAgentCommandResult(
      { stdout: `ok ${secret}`, stderr: "", code: 0 },
      [secret],
    );
    expect(cmd).toEqual({ stdout: `ok ${REDACTED_MARKER}`, stderr: "", code: 0 });
  });

  it("commits atomically via .staging-<uuid> and recovers interrupted .previous backups", async () => {
    const storeRoot = makeTempDir("rakazo-home-store-");
    const sourceDir = makeTempDir("rakazo-home-src-");
    const checkoutDir = makeTempDir("rakazo-home-checkout-");
    const store = new LocalAgentHomeStore(storeRoot);
    const context = { signal: new AbortController().signal };

    mkdirSync(path.join(sourceDir, "bots", "bot-a"), { recursive: true });
    mkdirSync(path.join(sourceDir, "shared"), { recursive: true });
    mkdirSync(path.join(sourceDir, "node_modules", "pkg"), { recursive: true });
    writeFileSync(path.join(sourceDir, "bots", "bot-a", "note.txt"), "hello bot a", "utf8");
    writeFileSync(path.join(sourceDir, "shared", "hello.txt"), "shared doc", "utf8");
    writeFileSync(path.join(sourceDir, "node_modules", "pkg", "x.js"), "ignored", "utf8");

    const rev = await store.commit("team-owner", sourceDir, context);
    expect(rev.startsWith("rev-")).toBe(true);

    expect(await store.readFile("team-owner", "shared/hello.txt", context)).toBe("shared doc");
    await store.checkout("team-owner", checkoutDir, context);
    expect(await store.readFile("team-owner", "bots/bot-a/note.txt", context)).toBe(
      "hello bot a",
    );

    const exported: string[] = [];
    for await (const file of store.exportHome("team-owner", context)) {
      exported.push(file.path);
    }
    expect(exported.sort()).toEqual(["bots/bot-a/note.txt", "shared/hello.txt"]);

    // Simulate an interrupted swap leaving only homes/<key>.previous on disk
    const homeDir = store.pathFor("team-owner");
    rmSync(homeDir, { recursive: true, force: true });
    mkdirSync(`${homeDir}.previous/shared`, { recursive: true });
    writeFileSync(`${homeDir}.previous/shared/recovered.txt`, "from backup", "utf8");

    expect(await store.readFile("team-owner", "shared/recovered.txt", context)).toBe(
      "from backup",
    );

    // Reject symlinks escaping home
    const outsideFile = path.join(makeTempDir("rakazo-outside-"), "secret.txt");
    writeFileSync(outsideFile, "top-secret", "utf8");
    symlinkSync(outsideFile, path.join(homeDir, "escape.txt"));
    await expect(store.readFile("team-owner", "escape.txt", context)).rejects.toThrow();
  });
});
