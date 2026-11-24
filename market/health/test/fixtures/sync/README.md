# Shared LAN sync vectors

Copied from the health desktop app's repository, `crates/health-core/tests/fixtures/sync/`, at commit `c21aa51`
(its generator is `crates/health-core/tests/sync_vectors.rs`). `vectors.json` holds the expected inventory wire
text, digest and fingerprints of `profile.db`, and of the subset and part exports made from it; the `.db` files are
the databases the desktop produced. This one's checker is `../../sync-vectors.test.ts`.

The files are not edited here. When the desktop regenerates them, copy the folder again and update the commit above.
