# Shared room vectors

Copied from the health backend's shared vectors, `vectors/health-vectors/room/`, from its uncommitted `room` branch on 2026-12-07
(`flow.json` again on 2026-12-19, with the air readings at check-in).
`codes.json` is the backend's room code whitelist (code, unit, range, kind); `flow.json` is one run of the room API on an empty
backend: scan page, check-in, data pages that start with the air readings at check-in, a room change, leaving and expiry. Their checkers are
`../../room-catalog.test.ts` (every code is a `level` code in the catalog with the same unit) and `../../room-flow.test.ts`
(the web plays one account's steps in order and stores what it pulls).

The files are not edited here. When the backend changes them, copy them again and update the line above.
