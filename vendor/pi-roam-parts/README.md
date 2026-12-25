# pi-roam-parts

Three pure parts of the Roam app: search over chat text that contains Chinese, Japanese or Korean, the rules for one agent messaging another, and how a tool call ended. Vendored from [earendil-works/pi](https://github.com/earendil-works/pi).

- Upstream commit: `earendil-works/pi@79ebc061f9777c9253bdb07da4dff97832f118f2`
- License: MIT (`LICENSE`)

The app itself is not published to npm; only its engine (`@earendil-works/pi-durable`) is a normal dependency.

## Upstream source mapping and modifications

- `src/message-query.ts`: `apps/roam/plugins/search/message-query.ts`, unmodified.
- `src/agent-rules.ts`: `apps/roam/plugins/agent-to-agent/rules.ts`. `decide`, `startRefusal` and `Facts` are unmodified except that `SessionId` and `ThingId` are plain strings. Removed `Called`, its two refusals and `inboxState`, which read Roam's own things and privacy setting. The refusal texts name a Bot instead of a session.
- `src/call-status.ts`: `callStatus`, `resultStatus`, `diagnosticsOf`, `callFailed`, `shownOutput` and `listedCalls` of `apps/roam/plugins/transcript/cards.ts`. They take a result entry and a slot directly instead of Roam's `CallRef` and `ToolCall`. Stored details and diagnostics that are not lists read as none. The card drawing, summaries and `call-step.ts`, which feed Roam's React timeline, are not included.
- `test/agent-rules.test.ts`: `apps/roam/plugins/agent-to-agent/test/rules.test.ts`, without its `inboxState` cases. The other two tests are Pol's own.
