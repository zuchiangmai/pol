// What 设置's 身份 section hands its view (ctx.views.show("identity.section", identity)).
// The view came with pol (packages/ui/src/views/identity/) and fills V0.2's
// place hall.section, as V0.2's identity app did. What it is given comes from
// the shell (apps/web), which holds the keys: the view sees whether the
// recovery key is saved and can ask for it to be shown, saved and checked, but
// never holds the signing key (zumind 0121).

/**
 * Where the recovery key is, as this device knows it:
 * - "unsaved": this device made the identity and still keeps the key's only copy;
 * - "saved": it was saved and checked here, and this device dropped its copy;
 * - "elsewhere": this device never had it (it was logged in from another device).
 */
export type RecoveryState = "unsaved" | "saved" | "elsewhere";

/** The person on this device. */
export interface IdentityMe {
  readonly did: string;
  /** Their name in the city (garden); null when they have none or it cannot be read now. */
  readonly name: string | null;
  /** The signing key's public half, as a multikey. */
  readonly publicKey: string;
}

/** What checking a recovery key typed or filled back came to. */
export type RecoveryCheck = "saved" | "empty" | "no-match";

export interface IdentityApi {
  /** The person on this device; undefined when none is signed in. */
  me(): IdentityMe | undefined;
  recovery(): RecoveryState;
  /** The recovery key as the person saves it; only while it is unsaved. */
  recoveryKey(): string | undefined;
  /**
   * Checks the whole key filled back from the password manager, pasted or typed (spaces and line breaks
   * ignored). On a match this device drops its copy and the state becomes "saved".
   */
  confirm(typed: string): Promise<RecoveryCheck>;
  /** Why signing out is refused now (the recovery key's only copy is here); undefined when it is not. */
  signOutRefusal(): string | undefined;
  /** Signs out of this device and goes to the desktop; the reason when it is refused. */
  signOut(): Promise<string | undefined>;
  /** Calls `changed` when the answers above changed; what it returns stops it. */
  watch(changed: () => void): () => void;
}
