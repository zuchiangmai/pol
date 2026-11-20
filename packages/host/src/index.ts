// @pol/host: the host of a city. It keeps each person's records in their own
// SQLite file (zumind 0098), files once per CID under blobs/, and answers the
// endpoints of the Zu specifications.

export * from "./auth.ts";
export * from "./blobs.ts";
export * from "./deliver.ts";
export * from "./diff.ts";
export * from "./endpoints.ts";
export * from "./handles.ts";
export * from "./http.ts";
export * from "./live.ts";
export * from "./near.ts";
export * from "./person.ts";
// The city's Social Layer login and own keys, which the upgrade from V0.2 carries V0.2's into (packages/upgrade carry.ts).
export { type Account, type CredentialStore, type Credentials, solaCredentials } from "./plugins/sola.ts";
export { cityKeys, type KeyStore } from "./plugins/svc-kit.ts";
export * from "./query.ts";
export * from "./rasl.ts";
export * from "./recs.ts";
export * from "./relay.ts";
export * from "./respond.ts";
export * from "./storage.ts";
export * from "./svc.ts";
export * from "./tree.ts";
export * from "./upload.ts";

import type { KeyResolver } from "./deliver.ts";

/** A key resolver from a fixed table of DIDs and their Zu signing keys, for tests and development. */
export function staticKeys(table: Record<string, string[]>): KeyResolver {
  const has = (by: string, pub: string) => (table[by] ?? []).includes(pub);
  return { isKeyOf: has, isCurrentKey: has };
}
