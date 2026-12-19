# rakazo-computer

Runtime-independent shared computer workspace path mapping, portable save filtering, restore detection, and lease TTL primitives vendored from [elie222/rakazo](https://github.com/elie222/rakazo).

- Upstream commit: `elie222/rakazo@fd7a6689425773a401f03ec01935c7a895fab407`
- License: Apache-2.0 (`LICENSE`)

## Upstream Source Mapping & Modifications

Adapted for Pol's workspace TS configuration (`erasableSyntaxOnly`, `exactOptionalPropertyTypes`, NodeNext `.ts` relative imports) with `@rakazo/db` Prisma dependencies removed:

- `src/computer-support.ts`, `src/shell-quote.ts`:
  From `packages/adapters/src/computers/screens/computer-support.ts` and `packages/core/src/primitives/shell-quote.ts`.
  Kept `teamBotWorkspaceDirectory`, `resolveBotWorkspacePath`, `resolveBotWorkspaceCwd`, `displayBotWorkspacePath`, `WorkspacePathError`, and `shellQuote`.
- `src/workspace-save-policy.ts`:
  From `packages/adapters/src/storage/workspace-save-policy.ts`.
  Kept `shouldSkipPortableWorkspaceFile`, `CACHE_DIRECTORY_SIGNATURE`, and `MAX_CACHE_DIRECTORY_TAG_BYTES`.
- `src/computer-recovery.ts`, `src/computer-execution-lease.ts`, `src/types.ts`:
  From `packages/adapters/src/computers/computer-recovery.ts` and `packages/adapters/src/computers/computer-execution-lease.ts`.
  Kept `needsWorkspaceRestore`, `EXECUTION_LEASE_MS`, and `ComputerMode`.
