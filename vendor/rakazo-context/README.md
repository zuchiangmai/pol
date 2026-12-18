# rakazo-context

Runtime context selection, intra-run append-only cache preservation, cold tool-result recovery, image token planning, and thinking-signature helpers vendored from [elie222/rakazo](https://github.com/elie222/rakazo).

- Upstream commit: `elie222/rakazo@fd7a6689425773a401f03ec01935c7a895fab407`
- License: Apache-2.0 (`LICENSE`)

## Upstream Source Mapping & Modifications

Adapted for Pol's workspace TS configuration (`erasableSyntaxOnly`, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, NodeNext `.ts` relative imports) against `@earendil-works/pi-ai@1.10.0` with zero `@rakazo/db`, Prisma, zod, or `@rakazo/logging` dependencies:

- `src/context-cache-tracker.ts`:
  From `packages/adapters/src/runtime/context/context-cache-tracker.ts`.
  Kept `ContextCacheTracker` (`O(N)` streaming SHA-256 prefix predictor & `cacheReadTokens` reuse observer) and `providerContextPrefix`; declared class fields explicitly for `erasableSyntaxOnly` and added `| undefined` to optional fields for `exactOptionalPropertyTypes`.
- `src/tool-result-recovery.ts`, `src/tool-result-recovery.prompt.ts`, `src/tool-result-recovery.tool-definition.ts`, `src/text-boundary.ts`, `src/redact-text.ts`:
  From `packages/adapters/src/runtime/context/tool-result-recovery*.ts`, `packages/core/src/primitives/slice-well-formed.ts`, `packages/core/src/messages/markdown-plain.ts`, `packages/adapters/src/integrations/connector-safety.ts`, `packages/adapters/src/runtime/pi/pi-runtime-errors.ts`, and `packages/core/src/messages/events.ts`.
  Kept `ToolResultRecovery` (4 KB UTF-16-safe pagination, 1 MB/result and 4 MB/attempt UTF-8 bounds, secret redaction), `shortenToolResultPage`, `expireToolResultNotice`, `readToolResult`, `sliceWellFormed`, and `textBoundary`; declared `ToolResultRecovery.secrets` explicitly for `erasableSyntaxOnly`.
- `src/context-pruning.ts`:
  From `packages/adapters/src/runtime/context/context-pruning.ts`.
  Kept `pruneStalePageStateContext` (newest 3 snapshots >= 1,000 chars), `pruneComputerScreenshotContext` (newest 2 tool screenshots, never dropping user images), `pruneForRebuild`, `ModelImageLimitError`, `normalizedImageLimit`, `imagePartCount`, `unreadToolResults`, and `requiredRebuildImageCount`; adapted `imagePartCount` iteration cleanly for `@earendil-works/pi-ai@1.10.0` `Message` unions.
- `src/context-selection.ts`, `src/runtime-context.prompt.ts`, `src/verbatim-mcp-result.ts`:
  From `packages/adapters/src/runtime/context/context-selection.ts`, `packages/adapters/src/runtime/context/runtime-context.prompt.ts`, `packages/adapters/src/mcp/verbatim-mcp-result.ts`, and `historyAnchor` from `runtime-context.ts`.
  Exported `shortenStructuredResult`, `shortenMcpEnvelope`, and 1-in-4 SHA-256 `historyAnchor` directly alongside `estimateTextTokens`, `estimateContextTokens`, `shortenToolResultText`, `shortenPlainText`, `selectContext`, `ContextBudgetError`, `OMITTED_BEFORE_USE`, and `OMITTED_AFTER_USE`; declared `ContextBudgetError.budget` explicitly for `erasableSyntaxOnly`.
- `src/runtime-context.ts`, `src/thinking-signatures.ts`, `src/runtime-limits.ts`:
  From `packages/adapters/src/runtime/context/runtime-context.ts`, `packages/adapters/src/runtime/thinking-signatures.ts`, `packages/adapters/src/runtime/pi/pi-runtime-limits.ts`, and `packages/adapters/src/models/endpoints/request-window.ts`.
  Kept `createRuntimeContextPolicy` (intra-run append-only prefix preservation, `rebuildPaysOff`, 25% `rebuildWithHeadroom`, cross-run projections), `withLeadingUser`, `withoutThinkingFrom`, `withoutThinkingBlocks`, and `isThinkingSignatureMismatch`; replaced `@rakazo/logging` with an optional `onWarn` callback and adapted message text extraction for `@earendil-works/pi-ai@1.10.0`.
- `src/pi-image-context.ts`, `src/image-dimensions.ts`:
  From `packages/adapters/src/runtime/pi/pi-image-context.ts` and `packages/adapters/src/media/image-dimensions.ts`.
  Kept header-only `estimatePiImageTokens` and `imageHeaderDimensions` for PNG, APNG, WebP (static and animated), GIF (single and multi-frame), and JPEG without full image decoding.
- `src/reported-context-window.ts`:
  From `packages/adapters/src/runtime/context/reported-context-window.ts`.
  Exposed provider-agnostic `parseReportedContextWindow` alongside upstream `reportedContextWindow` and `reducedContextWindow`.
- `src/types.ts`:
  Consolidated pure TypeScript interfaces and constants from `@rakazo/contracts`, `@rakazo/adapter-kit`, `@rakazo/core`, and `pi-local-provider-id.ts` with `exactOptionalPropertyTypes`-compatible optional fields.
