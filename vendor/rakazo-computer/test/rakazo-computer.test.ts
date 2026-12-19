import { describe, expect, it } from "vitest";
import {
  CACHE_DIRECTORY_SIGNATURE,
  type ComputerMode,
  displayBotWorkspacePath,
  EXECUTION_LEASE_MS,
  MAX_CACHE_DIRECTORY_TAG_BYTES,
  needsWorkspaceRestore,
  resolveBotWorkspaceCwd,
  resolveBotWorkspacePath,
  shellQuote,
  shouldSkipPortableWorkspaceFile,
  teamBotWorkspaceDirectory,
  WorkspacePathError,
} from "../src/index.ts";

describe("rakazo-computer path mapping and containment", () => {
  it("maps team bot relative, shared, and explicit root paths cleanly", () => {
    const team: ComputerMode = "team";
    const dedicated: ComputerMode = "dedicated";
    expect(teamBotWorkspaceDirectory("bot-a")).toBe("bots/bot-a");
    expect(resolveBotWorkspacePath(team, "bot-a", "note.txt")).toBe("bots/bot-a/note.txt");
    expect(resolveBotWorkspacePath(team, "bot-a", "shared/hello.txt")).toBe("shared/hello.txt");
    expect(resolveBotWorkspacePath(team, "bot-a", "bots/bot-b/other.txt")).toBe("bots/bot-b/other.txt");
    expect(resolveBotWorkspacePath(team, "bot-a", "/shared/top.txt")).toBe("shared/top.txt");
    expect(resolveBotWorkspacePath(team, "bot-a", "~/draft.md")).toBe("draft.md");
    expect(resolveBotWorkspacePath(team, "bot-a", "/home/rakazo/draft.md")).toBe("draft.md");
    expect(resolveBotWorkspacePath(dedicated, "bot-a", "note.txt")).toBe("note.txt");
  });

  it("resolves team and dedicated cwd, formats display paths, and rejects path traversal", () => {
    expect(resolveBotWorkspaceCwd("team", "bot-a", undefined)).toBe("bots/bot-a");
    expect(resolveBotWorkspaceCwd("team", "bot-a", ".")).toBe("bots/bot-a");
    expect(resolveBotWorkspaceCwd("team", "bot-a", "subdir")).toBe("bots/bot-a/subdir");
    expect(resolveBotWorkspaceCwd("team", "bot-a", "shared/data")).toBe("shared/data");
    expect(resolveBotWorkspaceCwd("team", "bot-a", "/workspace/bots/bot-a")).toBe("/workspace/bots/bot-a");
    expect(resolveBotWorkspaceCwd("dedicated", "bot-a", undefined)).toBeUndefined();
    expect(resolveBotWorkspaceCwd("dedicated", "bot-a", "~/work")).toBe("work");
    expect(() => resolveBotWorkspacePath("team", "bot-a", "shared/../../secret")).toThrow(WorkspacePathError);
    expect(() => teamBotWorkspaceDirectory("../bot-a")).toThrow(WorkspacePathError);

    expect(displayBotWorkspacePath("team", "bot-a", "note.txt", "bots/bot-a/note.txt")).toBe("note.txt");
    expect(displayBotWorkspacePath("team", "bot-a", "shared/hello.txt", "shared/hello.txt")).toBe("shared/hello.txt");
    expect(shellQuote("it's clean")).toBe("'it'\"'\"'s clean'");
  });
});

describe("rakazo-computer workspace save policy, restore checks, and lease TTL", () => {
  it("skips package caches, logs, and browser cache directories and exposes CACHEDIR.TAG constants", () => {
    expect(CACHE_DIRECTORY_SIGNATURE).toBe("Signature: 8a477f597d28d172789f06886806bc55");
    expect(MAX_CACHE_DIRECTORY_TAG_BYTES).toBe(1024);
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

  it("evaluates workspace restore conditions and execution lease duration", () => {
    expect(EXECUTION_LEASE_MS).toBe(300_000);
    expect(
      needsWorkspaceRestore(
        { providerRef: "vm-1", kind: "exe", restorePending: false },
        { id: "c1", botId: "b1", kind: "exe", providerRef: "vm-1", fresh: false },
        false,
      ),
    ).toBe(false);
    expect(
      needsWorkspaceRestore(
        { providerRef: "vm-1", kind: "exe", restorePending: false },
        { id: "c1", botId: "b1", kind: "exe", providerRef: "vm-2" },
        false,
      ),
    ).toBe(true);
    expect(
      needsWorkspaceRestore(
        { providerRef: "vm-1", kind: "exe", restorePending: true },
        { id: "c1", botId: "b1", kind: "exe", providerRef: "vm-1", fresh: false },
        false,
      ),
    ).toBe(true);
    expect(
      needsWorkspaceRestore(
        { providerRef: "vm-1", kind: "exe", restorePending: false },
        { id: "c1", botId: "b1", kind: "exe", providerRef: "vm-1", fresh: false },
        true,
      ),
    ).toBe(true);
  });
});
