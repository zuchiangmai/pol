// What ui-identity's two halves share: the object layer (the service
// `uiIdentity`, ../index.ts and the models beside it) and the interface
// plugin (client/). Types only, and the one sentence both say. The interface
// is given sources and actions made of these; it never holds the signing key,
// and holds the recovery key only while it is unsaved and shown.

/** Where the page's identity side reaches. */
export interface IdentityConfig {
  /** The did:zu directory. */
  readonly directory: string;
  /** Plain HTTP and did:web:localhost are allowed in development. */
  readonly dev: boolean;
  /** The page's own host: its own origin, whose /.well-known/ is the host's. */
  readonly host: string;
}

/**
 * Where the recovery key is, as this device knows it:
 * - "unsaved": this device made the identity and still keeps the key's only copy;
 * - "kept": it was saved and filled back here, and this device keeps a copy too, to show it again (owner 2026-11-21);
 * - "saved": it was saved and checked here, and this device dropped its copy (before 2026-11-21);
 * - "elsewhere": this device never had it (it was logged in from another device).
 */
export type RecoveryState = "unsaved" | "kept" | "saved" | "elsewhere";

/** What checking a recovery key typed or filled back came to. */
export type RecoveryCheck = "saved" | "empty" | "no-match";

/** The person on this device, as the pages show them: never the signing key. */
export interface Person {
  readonly did: string;
  /** Their name in the city (garden); null when they have none or it cannot be read now. */
  readonly name: string | null;
  /** Their handle in the city (<name>.<domain>, specs/map.md), when the city issues handles; else null. */
  readonly handle: string | null;
  /** The signing key's public half, as a multikey. */
  readonly publicKey: string;
  readonly recovery: RecoveryState;
  /** Kept here and time to fill it back once, to show it is still where it was saved (recovery.ts nextCheck). */
  readonly due: boolean;
  /** When the key was last shown kept on this device (filled back, pasted or read from the picture); null when never. */
  readonly checked: number | null;
  /** Whether 稍后再说 is still theirs this time: once, for a week (Signal's VerifyBackupKeyReminderSchedule). */
  readonly snooze: boolean;
}

/** One account kept in this device's keyring, as the switcher and login screen show it (never the signing key). */
export interface AccountItem {
  readonly did: string;
  readonly name: string | null;
  readonly handle: string | null;
  readonly recovery: RecoveryState;
  readonly current: boolean;
}

/** Whether a handle can be taken: its form is not one, someone else holds it, it is free; the city cannot be asked. */
export type NameCheck = "bad" | "taken" | "free" | "unknown";

/** Why 新建身份 stopped: whether the identity was made (only the name was not taken), what the host said of the name, why. */
export interface MakeFailure {
  readonly made: boolean;
  /** The host's word on the name: "deny" (someone holds it), "bad" (not a name it takes). */
  readonly word: string | undefined;
  readonly why: string;
}

/** 登录 with a device that holds the identity, on the new device (login.md "Between Devices"). */
export type Receiving =
  /** Making the code. */
  | { readonly step: "starting" }
  /** The code, until `until`; `url` is what the other device reads. */
  | { readonly step: "code"; readonly url: string; readonly until: number }
  /** Nobody read it in time. */
  | { readonly step: "expired" }
  /** What arrived could not be read. */
  | { readonly step: "unreadable" }
  /**
   * The number both devices show and the identity this one becomes; `replaces` when another is here now; `taking`
   * once 一致; `refused` when what arrived does not check out against the directory.
   */
  | {
      readonly step: "compare";
      readonly number: string;
      readonly did: string;
      readonly replaces: boolean;
      readonly taking: boolean;
      readonly refused: boolean;
    }
  /** The numbers did not match: nothing was taken. */
  | { readonly step: "cancelled" };

/** 连接新设备 on the device that holds the identity (/give with the viewfinder, /link from a phone's camera). */
export type Giving =
  /** The viewfinder, waiting for a code (/give). */
  | { readonly step: "scan" }
  /** Reading the code a phone's camera opened (/link). */
  | { readonly step: "reading" }
  /** The link a phone's camera opened is cut short (/link). */
  | { readonly step: "cut" }
  /** This browser holds no identity: the identity is on the home screen's app (/link). */
  | { readonly step: "none" }
  /** Which city and site the new device logs in at, before anything leaves; `sending` once 允许. */
  | {
      readonly step: "confirm";
      readonly name: string | undefined;
      readonly city: string | undefined;
      readonly site: string;
      readonly sending: boolean;
    }
  /** Sent: the number the new device should show. */
  | { readonly step: "sent"; readonly number: string }
  /** The new device's code was used already. */
  | { readonly step: "used" }
  /** Nothing was handed over, and why; `answered` when it failed after 允许 (the page then leads back). */
  | { readonly step: "failed"; readonly why: string; readonly answered: boolean };

/** The login page another origin on this device opens (login.md "On the Same Device"). */
export type Asked =
  /** Reading the keys. */
  | { readonly step: "opening" }
  /** Not opened by a page that wants to log in. */
  | { readonly step: "alone" }
  /** This site holds no identity on this device. */
  | { readonly step: "none" }
  /** Waiting for the opener's request. */
  | { readonly step: "waiting" }
  /** The opener at `origin` asks for this identity. */
  | { readonly step: "asked"; readonly origin: string; readonly did: string };
