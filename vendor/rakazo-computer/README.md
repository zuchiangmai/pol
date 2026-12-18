# rakazo-computer

Runtime-independent shared computer workspace, recovery, redaction, and home-storage primitives vendored from [elie222/rakazo](https://github.com/elie222/rakazo).

- Upstream commit: `elie222/rakazo@fd7a6689425773a401f03ec01935c7a895fab407`
- License: Apache-2.0 (`LICENSE`)

## Upstream Source Mapping & Modifications

Adapted for Pol's workspace TS configuration (`erasableSyntaxOnly`, `exactOptionalPropertyTypes`, NodeNext `.ts` relative imports) with `@rakazo/db` Prisma dependencies and native `koffi` bindings removed:

- `src/computer-support.ts`, `src/shell-quote.ts`:
  From `packages/adapters/src/computers/screens/computer-support.ts` and `packages/core/src/primitives/shell-quote.ts`.
  Kept path mapping (`teamBotWorkspaceDirectory`, `resolveBotWorkspacePath`, `resolveBotWorkspaceCwd`, `resolveBotUploadPath`, `displayBotWorkspacePath`, `normalizeWorkspacePath`, `workspaceRelativePath`, `workspacePath`, `workspaceCwd`, `outsideWorkspaceHome`, `WorkspacePathError`, `shellQuote`).
- `src/workspace-save-policy.ts`:
  From `packages/adapters/src/storage/workspace-save-policy.ts`.
  Replaced `@rakazo/logging` `bestEffort` with inline `catch` cleanup so no external workspace dependency is required.
- `src/workspace-shell.ts`, `src/portable-batcher.ts`:
  From `packages/adapters/src/computers/sandbox/workspace-shell.ts` and pure batching functions from `packages/adapters/src/computers/computer-workspace.ts`.
  Removed Prisma/`SandboxProvider` orchestration; declared `PortableFileBatcher` fields explicitly for `erasableSyntaxOnly`.
- `src/computer-recovery.ts`, `src/computer-execution-lease.ts`:
  From `packages/adapters/src/computers/computer-recovery.ts`, pure timing/claim helpers from `packages/adapters/src/computers/computer-execution-lease.ts`, and `packages/core/src/computers/computer-state.ts`.
  Omitted Prisma transaction helpers (`@rakazo/db`).
- `src/agent-environment.ts`, `src/redact-secrets.ts`, `src/secret-matcher.ts`:
  From `packages/adapters/src/computers/sandbox/agent-environment.ts`, `packages/core/src/messages/events.ts` (`redactSecrets`, `redactSecretsAfter`), and `packages/core/src/messages/secret-matcher.ts`.
- `src/home.ts`, `src/file-handle-path.ts`:
  From `packages/adapters/src/storage/home.ts` and `packages/adapters/src/storage/file-handle-path.ts`.
  Kept Linux `/proc/self/fd` containment; replaced `koffi` Darwin/Win32 FFI calls with pure-Node `FileHandle.stat()` + `lstat`/`realpath` `dev`/`ino` verification so zero native addons are required.
