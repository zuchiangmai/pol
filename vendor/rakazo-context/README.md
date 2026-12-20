# rakazo-context

Cold tool-result recovery and completion token-limit helpers vendored from [elie222/rakazo](https://github.com/elie222/rakazo).

- Upstream commit: `elie222/rakazo@fd7a6689425773a401f03ec01935c7a895fab407`
- License: Apache-2.0 (`LICENSE`)

## Upstream Source Mapping & Modifications

Adapted for Pol's workspace TS configuration (`erasableSyntaxOnly`, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, NodeNext `.ts` relative imports) with zero external runtime imports:

- `src/tool-result-recovery.ts`, `src/tool-result-recovery.prompt.ts`, `src/tool-result-recovery.tool-definition.ts`, `src/text-boundary.ts`, `src/redact-text.ts`, `src/types.ts`:
  From `packages/adapters/src/runtime/context/tool-result-recovery*.ts`, `packages/core/src/primitives/slice-well-formed.ts`, `packages/adapters/src/integrations/connector-safety.ts`, `packages/adapters/src/runtime/pi/pi-runtime-errors.ts`, `packages/core/src/messages/events.ts`, and `@rakazo/contracts`.
  Kept `ToolResultRecovery` (4 KB UTF-16-safe pagination, 1 MB/result and 4 MB/attempt UTF-8 bounds, secret redaction), `READ_TOOL_RESULT`, `readToolResult`, and `TOOL_RESULT_UNAVAILABLE`.
- `src/runtime-limits.ts`:
  From `packages/adapters/src/runtime/pi/pi-runtime-limits.ts` and `packages/adapters/src/models/endpoints/request-window.ts`.
  Kept `REASONING_MODEL_MAX_TOKENS` and `resolveCompletionMaxTokens` (with private 4,096-token default and 25% context-window output reserve).

## Short texts

The separate `rakazo-context/reply` export in `src/reply.ts` adapts
[elie222/rakazo at d4db656a](https://github.com/elie222/rakazo/tree/d4db656ac589f1cd03ea3c2bb4ed189f4f92517d) under Apache-2.0 (see LICENSE).
The guidance and steering come from `packages/adapters/src/runs/assembly/run-replies.prompt.ts`.
The caller supplies page availability. The mode selector enumerates the supported triggers from
`packages/core/src/runs/run-state.ts` and falls back to chat for unknown input.
Interim text helpers from `packages/adapters/src/runs/lifecycle/user-progress.ts` use the existing
local UTF-16 boundary function. Pol supplies the tool names and restricts eligibility to personal turns.
