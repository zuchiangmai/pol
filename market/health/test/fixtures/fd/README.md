# Shared ForceDecks vectors

Copied from the health backend's shared vectors, `vectors/health-vectors/`, at commit `5f57579`.
`fd-metrics.json` is the backend's CMJ whitelist (code, unit, the ForceDecks field and its factor);
`fd-result.json` holds gateway payloads and the `obs` the backend seals from them. This one's checker is
`../../fd-catalog.test.ts`: every code is in `FD_METRICS` with the same unit, byte for byte, and each case's `obs`
goes into the database as it is, not into review.

The files are not edited here. When the backend changes them, copy them again and update the commit above.
