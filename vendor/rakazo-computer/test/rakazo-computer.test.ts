import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  BOOT_CLAIM_STALE_MS,
  CACHE_DIRECTORY_SIGNATURE,
  damageRecovery,
  displayBotWorkspacePath,
  EXECUTION_LEASE_MS,
  failedProvision,
  failedReplacementState,
  isAbandonedLifecycleClaim,
  isLiveSuspending,
  isTaggedCacheDirectory,
  needsWorkspaceRestore,
  normalizeWorkspacePath,
  outsideWorkspaceHome,
  provisionRollback,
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
