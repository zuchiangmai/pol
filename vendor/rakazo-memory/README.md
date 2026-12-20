# rakazo-memory

Runtime-independent durable memory expiry stamping and prompt budget assembly primitives vendored from [elie222/rakazo](https://github.com/elie222/rakazo).

- Upstream commit: `elie222/rakazo@fd7a6689425773a401f03ec01935c7a895fab407`
- License: Apache-2.0 (`LICENSE`)

## Upstream Source Mapping & Modifications

Adapted for Pol's workspace TS configuration (`erasableSyntaxOnly`, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, NodeNext `.ts` relative imports) with `@rakazo/db` Prisma, external cron dependencies, and unused memory-tool/recall modules removed:

- `src/memory-expiry.ts`, `src/wall-clock.ts`:
  From `packages/adapters/src/memory/memory-expiry.ts` and `packages/core/src/primitives/time.ts`.
  Implemented `wallClock` via pure `Intl.DateTimeFormat` and kept `endDate`, `latestEndedDate`, and `stampMemoryEntry`.
- `src/memory-context.prompt.ts`:
  From `packages/adapters/src/memory/memory-context.prompt.ts`.
  Kept `buildAgentMemoryPrompt`, `agentMemoryMaxBytes`, and `MemoryPromptDocument` with internal prompt-tag escaping and UTF-8 truncation.
- `src/bot-memory-limit.ts`, `src/utf8.ts`:
  From `packages/core/src/node/bot-memory-limit.ts` and `packages/core/src/primitives/utf8.ts`.
  Kept `botMemoryMaxBytes` and `byteLength`.
