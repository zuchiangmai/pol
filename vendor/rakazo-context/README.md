# rakazo-context

Cold tool-result recovery and completion token-limit helpers vendored from [elie222/rakazo](https://github.com/elie222/rakazo).

- Upstream commit: `elie222/rakazo@fd7a6689425773a401f03ec01935c7a895fab407`
- License: Apache-2.0 (`LICENSE`)

## Upstream Source Mapping & Modifications

Adapted for Pol's workspace TS configuration (`erasableSyntaxOnly`, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, NodeNext `.ts` relative imports) against `@earendil-works/pi-ai@1.10.0` with zero `@rakazo/db`, Prisma, zod, or `@rakazo/logging` dependencies:

- `src/tool-result-recovery.ts`, `src/tool-result-recovery.prompt.ts`, `src/tool-result-recovery.tool-definition.ts`, `src/text-boundary.ts`, `src/redact-text.ts`:
  From `packages/adapters/src/runtime/context/tool-result-recovery*.ts`, `packages/core/src/primitives/slice-well-formed.ts`, `packages/adapters/src/integrations/connector-safety.ts`, `packages/adapters/src/runtime/pi/pi-runtime-errors.ts`, and `packages/core/src/messages/events.ts`.
  Kept `ToolResultRecovery` (4 KB UTF-16-safe pagination, 1 MB/result and 4 MB/attempt UTF-8 bounds, secret redaction), `READ_TOOL_RESULT`, `readToolResult`, and `TOOL_RESULT_UNAVAILABLE`; declared `ToolResultRecovery.secrets` explicitly for `erasableSyntaxOnly` and pruned unused context-cache and page-shrinking exports.
- `src/runtime-limits.ts`, `src/types.ts`:
  From `packages/adapters/src/runtime/pi/pi-runtime-limits.ts`, `packages/adapters/src/models/endpoints/request-window.ts`, and `@rakazo/contracts`.
  Kept `DEFAULT_MODEL_MAX_TOKENS`, `REASONING_MODEL_MAX_TOKENS`, `effectiveContextWindow`, `effectiveOutputReserve`, `operatorMaxTokens`, and `resolveCompletionMaxTokens`.
