export { type Account, type CredentialStore, type Credentials, cityKeys, type KeyStore, solaCredentials } from "@pol/svc-kit";
export * from "./auth.ts";
export * from "./blobs.ts";
export * from "./deliver.ts";
export * from "./diff.ts";
export * from "./diff-sum.ts";
export * from "./endpoints.ts";
export * from "./handles.ts";
export * from "./http.ts";
export * from "./live.ts";
export * from "./pack.ts";
export * from "./person.ts";
export * from "./query.ts";
export * from "./rasl.ts";
export * from "./recs.ts";
export * from "./relay.ts";
export * from "./respond.ts";
export * from "./sets.ts";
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
