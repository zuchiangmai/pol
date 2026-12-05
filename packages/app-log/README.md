# `@pol/app-log`: Signed Record Log

`pol`'s record log plugin (migrated from V0.2): inspects, re-verifies, exports, and imports every signed record held on this device. Shipped as a dual-surface core plugin (`docs/frontend-standards.md`): the object layer (`src/index.ts`, `src/book.ts`) provides `model.log` (`src/model.ts`: `book` source plus verify, export, import, and nearby transfer actions) directly over `ctx.store`, while the UI plugin (`src/client/`, row `app-log-ui` in `pol-page`) mounts into `main` under key `app-log` at `/settings/log` and `/settings/log/<CID>` (reached via Settings → Data → Records). Browser file picking, downloads, clipboard copy, and sheets (`@pol/ui-kit` `Sheet`) are wired in `src/client/browser.ts`.

| Capability | Behavior |
|---|---|
| List | Queries `ctx.store.query({ all: true })` (including superseded and retracted records) plus host-rejected records (`ctx.store.refused()` with host error word) and marks unsent local writes (`pending`). Reads locally only while subscribed, coalescing store batches. |
| Re-verify | Verifies every record from scratch per `specs/record.md` ("Verifying a Record"): signature, signer key ownership against the local DID directory, `prev` link, and DRISL `body` CID. Offline unresolvable keys are counted separately rather than marked invalid. |
| Export | Writes the archive JSON below—either all local records or only records signed by the active identity. |
| Import | Accepts archives in the format below, verifying every record before calling `ctx.store.accept` and reporting rejected indices, CIDs, and reasons. |
| Send / Receive Nearby | Entry buttons wired for `@pol/near` peer-to-peer transfer (currently surfaces an unavailable notice until enabled). |

Imported records land in local `ctx.store` first; self-signed records missing on the host are pushed automatically on the next `ctx.sync` pass.

## Archive File Format

Human-inspectable JSON preserving exact signed DRISL bytes:

```json
{
  "format": "pol/records",
  "v": 1,
  "by": "did:zu:... (exporter DID, or empty when signed out)",
  "at": "2026-11-19T08:00:00.000Z",
  "records": [
    {
      "cid": "bafyrei...",
      "header": "<base64 DRISL header bytes>",
      "body": "<base64 DRISL body bytes>"
    }
  ]
}
```

- `header` holds the exact signed header bytes (`specs/record.md`, including `pub` and `sig`) whose hash is the record CID, so any reader can independently re-verify every record.
- `body` holds the DRISL body bytes matching `header.body` (omitted for tombstones where `header.body` is `null` or when the body is absent locally).
- `cid` is informational; `readArchive` recomputes the CID from `header` bytes and rejects mismatches.
- Records are ordered ascending by `at` and topologically after `prev`.
- Referenced media/audio blobs are not embedded; records carry blob CIDs fetched on demand from the city host.
- Malformed top-level files (`format`, `v`, or missing `records`) fail as a whole; individual malformed entries (invalid base64, non-canonical header, body CID mismatch) are skipped individually with explicit reasons (`src/archive.ts`: `writeArchive`, `readArchive`).
