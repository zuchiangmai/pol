# `@pol/app-log`: Signed Record Archive Format

External JSON export/import format (`src/archive.ts`: `writeArchive`, `readArchive`) preserving exact signed DRISL bytes:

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

- `header` holds exact signed DRISL header bytes (`pub` + `sig`); `readArchive` recomputes the CID and rejects mismatches.
- `body` is omitted for tombstones (`header.body === null`) or absent local bodies; referenced media blobs are not embedded.
- Records are ordered ascending by `at` and topologically after `prev`.
- Malformed top-level JSON fails as a whole; individual malformed entries are skipped with explicit reasons.
