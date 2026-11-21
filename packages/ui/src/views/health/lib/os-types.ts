// The members of V0.2's OsHandle (sibian-os src/lib/os.d.ts) that health
// used, in V0.2's shapes. In pol they are made in deps.ts from the shell's
// `os` and the app's `api`; nothing here reaches a kernel.

import type { Rec } from "./types.ts";

/** A box only this person and this app can open (V0.2: BoxApi). */
export interface BoxApi {
  seal(value: unknown): Promise<string>;
  open(sealed: string): Promise<any>;
  sealFile(bytes: Uint8Array): Promise<Uint8Array>;
  openFile(bytes: Uint8Array): Promise<Uint8Array>;
}

export interface OsHandle {
  me(): { id: string; name: string };
  /** A person's DID log, when one is known; pol has none to give: null. */
  didOf(who: string, did?: string): Promise<{ log: unknown; witness: unknown; assert?: Set<string>; [k: string]: unknown } | null>;
  box?: BoxApi;
  /** A signed request to the health backend: health's own account signs it (lib/account.ts), as a compact JWS */
  detach?(type: string, body?: any): Promise<{ jws: string }>;
  scratch: { get(k: string): Promise<any>; set(k: string, v: any): Promise<unknown> } | null;
}
