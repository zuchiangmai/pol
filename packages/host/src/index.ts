// @pol/host: the host of a city. It keeps each person's records in their own
// SQLite file (zumind 0098), files once per CID under blobs/, and answers the
// endpoints of the Zu specifications.

export * from "./blobs.ts";
export * from "./deliver.ts";
export * from "./endpoints.ts";
export * from "./http.ts";
export * from "./person.ts";
export * from "./query.ts";
export * from "./rasl.ts";
export * from "./recs.ts";
export * from "./respond.ts";
export * from "./storage.ts";
export * from "./upload.ts";

import type { KeyResolver } from "./deliver.ts";

/** A key resolver from a fixed table of DIDs and their Zu signing keys, for tests and development. */
export function staticKeys(table: Record<string, string[]>): KeyResolver {
  return { isKeyOf: (by, pub) => (table[by] ?? []).includes(pub) };
}
