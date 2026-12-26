# pi-session-view

The client side of a live pi conversation: a copy kept current from the server's frames, catching up after a dropped connection, loading earlier entries, and sending an unanswered message again without running it twice. Vendored from the pi example of [cloudflare/agents](https://github.com/cloudflare/agents).

- Upstream commit: `cloudflare/agents@1e22659ab14a52762165c66f8b21deb13259fdd1`
- License: MIT (`LICENSE`)

The example is not published to npm. No React, no socket and no storage: the caller passes messages in and gets a view out, so the browser and the tests run the same code.

## Upstream source mapping and modifications

- `src/outbox.ts`, `src/mirror.ts`, `src/view.ts`, `src/transcript.ts`, `src/protocol.ts`: the files of the same names in `examples/next/harnesses/pi/src/`.
  - Relative imports end in `.ts`, and array reads are checked, for this workspace's TypeScript settings.
  - `PiWhenBusy` and `PiSessionId` are declared in `protocol.ts` instead of imported from `agents/harness/pi`, which needs the Workers runtime.
- `test/view.test.ts`, `test/outbox.test.ts`: from `examples/next/harnesses/pi/src/tests/`, with the parts that need the Workers runtime left out. `packages/srv-demos/test/live.test.ts` covers those: a late joiner, a dropped connection and a message sent again.
