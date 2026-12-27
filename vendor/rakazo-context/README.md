# rakazo-context

Cold tool-result recovery, completion token-limit helpers, attachment/image bounds, run-error taxonomy, and background-helper prompt primitives vendored from [elie222/rakazo](https://github.com/elie222/rakazo).

- Upstream commits:
  - `elie222/rakazo@fd7a6689425773a401f03ec01935c7a895fab407` (`src/tool-result-recovery*.ts`, `src/runtime-limits.ts`)
  - `elie222/rakazo@d4db656ac589f1cd03ea3c2bb4ed189f4f92517d` (`src/reply.ts`)
  - `elie222/rakazo@668a5a5cdd628498d27878b846a4c967d825f9de` (`src/attachments.ts`, `src/errors.ts`, `src/helper-prompt.ts`)
  - `elie222/rakazo@b00f53daefc684845c8a5dc768316f09f1eccf71` (`src/agent-skill.ts`, `src/secret-matcher.ts`)
- License: Apache-2.0 (`LICENSE`; upstream `NOTICE` is omitted because it applies solely to the excluded `packages/core/src/agent-import/grok-bot.ts` module)

## Upstream Source Mapping & Modifications

Adapted for Pol's workspace TS configuration (`erasableSyntaxOnly`, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, NodeNext `.ts` relative imports) with zero external runtime imports, except `yaml` in `rakazo-context/agent-skill`:

- `src/tool-result-recovery.ts`, `src/tool-result-recovery.prompt.ts`, `src/tool-result-recovery.tool-definition.ts`, `src/text-boundary.ts`, `src/redact-text.ts`, `src/types.ts`:
  From `packages/adapters/src/runtime/context/tool-result-recovery*.ts`, `packages/core/src/primitives/slice-well-formed.ts`, `packages/adapters/src/integrations/connector-safety.ts`, `packages/adapters/src/runtime/pi/pi-runtime-errors.ts`, `packages/core/src/messages/events.ts`, and `@rakazo/contracts`.
  Kept `ToolResultRecovery` (4 KB UTF-16-safe pagination, 1 MB/result and 4 MB/attempt UTF-8 bounds, secret redaction), `READ_TOOL_RESULT`, `readToolResult`, and `TOOL_RESULT_UNAVAILABLE`.
- `src/runtime-limits.ts`:
  From `packages/adapters/src/runtime/pi/pi-runtime-limits.ts` and `packages/adapters/src/models/endpoints/request-window.ts`.
  Kept `REASONING_MODEL_MAX_TOKENS` and `resolveCompletionMaxTokens` (with private 4,096-token default and 25% context-window output reserve).
- `src/reply.ts` (`rakazo-context/reply`):
  From `packages/adapters/src/runs/assembly/run-replies.prompt.ts`, `packages/core/src/runs/run-state.ts`, and `packages/adapters/src/runs/lifecycle/user-progress.ts`.
- `src/attachments.ts` (`rakazo-context/attachments`):
  From `packages/contracts/src/threads/attachments.ts`, `packages/contracts/src/threads/message-blocks.ts`, `packages/core/src/messages/attachments.ts`, `packages/core/src/messages/attachments.prompt.ts`, `packages/adapters/src/media/image-mime-type.ts`, `packages/adapters/src/media/tool-result-image.ts`, `packages/adapters/src/runs/turn/run-turn-images.ts`, `packages/adapters/src/runs/turn/run-turn-images.prompt.ts`, and `packages/adapters/src/storage/thread-artifacts.prompt.ts` at `elie222/rakazo@668a5a5cdd628498d27878b846a4c967d825f9de`.
  Replaced native `sharp` inside `prepareImageForModel` with an injected WASM/Photon-compatible `ModelImageProcessor` interface plus header-level `MAX_INPUT_PIXELS` validation so `rakazo-context` keeps zero runtime dependencies.
- `src/errors.ts` (`rakazo-context/errors`):
  From `packages/adapter-kit/src/model-errors.ts`, `packages/contracts/src/runs/runs.ts`, `packages/core/src/runs/run-error.ts`, `packages/core/src/runs/stuck-work.ts`, `packages/adapters/src/runtime/context/context-pruning.ts`, and `packages/adapters/src/runs/lifecycle/run-fail.ts` at `elie222/rakazo@668a5a5cdd628498d27878b846a4c967d825f9de`.
  Extended status extraction to recognize Pol's `ProviderError.message` (`"<Provider>: <status|unreachable> <said>"`) and `providerFailure` formats, and added `KNOWN_NORMALIZED_RUN_SUMMARIES` / `isKnownNormalizedRunSummary` for safe user-facing summary verification.
- `src/helper-prompt.ts` (`rakazo-context/helper-prompt`):
  From `packages/contracts/src/text/prompt-data.ts` and `packages/adapters/src/tasks/background-helpers.prompt.ts` at `elie222/rakazo@668a5a5cdd628498d27878b846a4c967d825f9de`.
- `src/agent-skill.ts` (`rakazo-context/agent-skill`):
  From `packages/core/src/skills/agent-skill.ts` at `elie222/rakazo@b00f53daefc684845c8a5dc768316f09f1eccf71`.
  Kept `parseSkillMd` and `buildSkillMd` with their frontmatter repairs and limits. `ClientError` is a plain `Error`. The catalog, forced-skill and routine-mention parts are not included.
- `src/secret-matcher.ts`:
  From `packages/core/src/messages/secret-matcher.ts` at the same commit. Kept `createSecretMatcher` and `createIndexedMatcher` unmodified. The coordinate and line-break parts are not included.
- `src/redact-text.ts`, changed 2026-12-25: `redactSecrets` finds its ranges with `createSecretMatcher`, and `createStreamingRedactor` was added from `packages/core/src/messages/events.ts` at `elie222/rakazo@b00f53daefc684845c8a5dc768316f09f1eccf71`, without its coordinate, line-break and `skip` parts.
- `src/tool-result-recovery.ts` and `src/index.ts`, changed 2026-12-26: added optional `ToolResultRecoveryOptions` (`maxAttemptBytes`, `maxResultBytes`, `evictOldest`, `idFor`, `formatNotice`), `bytesUsed`/`idOf`, extra per-call secrets on `notice()`, and re-exported `sliceWellFormed`, `textBoundary`, and `TOOL_RESULT_BAD_OFFSET` (Apache-2.0 preserved).
- `test/agent-skill.test.ts`, `test/secret-matcher.test.ts`: the cases of the upstream tests of the same names that cover the kept parts. Timing checks are plain test timeouts, and `test/secret-matcher.test.ts` adds one case that splits the same text at every chunk size.
