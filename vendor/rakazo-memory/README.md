# rakazo-memory

Runtime-independent durable memory, expiry stamping, prompt budget assembly, atomic Markdown editing, archive search, and recall-query purification primitives vendored from [elie222/rakazo](https://github.com/elie222/rakazo).

- Upstream commit: `elie222/rakazo@fd7a6689425773a401f03ec01935c7a895fab407`
- License: Apache-2.0 (`LICENSE`)

## Upstream Source Mapping & Modifications

Adapted for Pol's workspace TS configuration (`erasableSyntaxOnly`, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, NodeNext `.ts` relative imports) with `@rakazo/db` Prisma and external cron dependencies removed:

- `src/memory-expiry.ts`, `src/wall-clock.ts`:
  From `packages/adapters/src/memory/memory-expiry.ts` and `wallClock` / `validTimezoneOrUtc` from `packages/core/src/primitives/time.ts`.
  Removed Prisma-backed `userMemoryDate`; implemented `wallClock` via pure `Intl.DateTimeFormat`.
- `src/memory-context.prompt.ts`:
  From `packages/adapters/src/memory/memory-context.prompt.ts`.
  Kept `buildAgentMemoryPrompt`, `agentMemoryMaxBytes`, `MemoryPromptDocument`, and archive prompt constants verbatim.
- `src/memory-tools.ts`:
  From `packages/adapters/src/memory/memory-tools.ts`.
  Kept `appendMemoryFact`, `editMemory`, `droppedQuotes`, and `readMemoryArchiveEntries` (atomic multi-op edits, 4 KB cap guard, `< 512` B consolidation cue, CJK bigram + English archive retrieval); omitted `@rakazo/adapter-kit` connector tool filter (`selectMemoryTools`).
- `src/recall-query.ts`:
  From `packages/adapters/src/memory/recall-query.ts`.
  Kept `runRecallQuery` payload unwrapping and peer-message extraction.
- `src/utf8.ts`, `src/prompt-data.ts`, `src/bot-memory-limit.ts`, `src/types.ts`:
  From `packages/core/src/primitives/utf8.ts`, `packages/core/src/primitives/slice-well-formed.ts`, `packages/contracts/src/text/prompt-data.ts`, `packages/core/src/node/bot-memory-limit.ts`, `packages/contracts/src/bots/bot-memory.ts`, `packages/core/src/messages/events.ts` (`REDACTED_MARKER`), and `packages/core/src/routines/inbound-routine.ts` (`INBOUND_PAYLOAD_TAG`).
