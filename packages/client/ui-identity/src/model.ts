import type { CardAvatar } from "@pol/app-kit";

interface IdentityCardOwner {
  readonly did: string;
}

declare module "../../../ui/node_modules/@deepseek-ai/dsh-client-ui-slots/lib/types/index.js" {
  interface SlotMap {
    "app-hall.card": { kind: "list"; scope: "root"; owner: IdentityCardOwner };
  }
}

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
  /** Their display nickname on `site/card` in this city; null when unset. */
  readonly nickname?: string | null;
  /** Their avatar on `site/card` in this city; null when unset. */
  readonly avatar?: CardAvatar | null;
  /** Their short `@name` handle in the city (`garden/name`); null when they have none or it cannot be read now. */
  readonly name: string | null;
  /** Their full domain handle in the city (`<name>.<domain>`, specs/map.md), when the city issues handles; else null. */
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
  readonly nickname?: string | null;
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
  | { readonly step: "starting" }
  | { readonly step: "code"; readonly url: string; readonly until: number }
  | { readonly step: "expired" }
  | { readonly step: "unreadable" }
  | {
      readonly step: "compare";
      readonly number: string;
      readonly did: string;
      readonly replaces: boolean;
      readonly taking: boolean;
      readonly refused: boolean;
    }
  | { readonly step: "cancelled" };

/** 连接新设备 on the device that holds the identity (/give with the viewfinder, /link from a phone's camera). */
export type Giving =
  | { readonly step: "scan" }
  | { readonly step: "reading" }
  | { readonly step: "cut" }
  | { readonly step: "none" }
  | {
      readonly step: "confirm";
      readonly name: string | undefined;
      readonly city: string | undefined;
      readonly site: string;
      readonly sending: boolean;
    }
  | { readonly step: "sent"; readonly number: string }
  | { readonly step: "used" }
  | { readonly step: "failed"; readonly why: string; readonly answered: boolean; readonly retrying?: boolean };

/** A Pol city whose `.well-known/pol-city` DID and PLC `#pol` (`type: "city"`) service endpoint match its origin. */
export interface VerifiedCity {
  readonly did: string;
  readonly origin: string;
  readonly site: string;
  readonly name: string | undefined;
}

/** Why `/login` refused to hand over an identity. */
export type LoginRefusal = "framed" | "same-origin" | "unverified" | "unreachable";

/** The login page another origin on this device opens (login.md "On the Same Device"). */
export type Asked =
  | { readonly step: "opening" }
  | { readonly step: "alone" }
  | { readonly step: "none" }
  | { readonly step: "waiting" }
  | { readonly step: "checking"; readonly origin: string }
  | { readonly step: "refused"; readonly origin: string; readonly why: LoginRefusal }
  | {
      readonly step: "asked";
      readonly city: VerifiedCity;
      readonly accounts: readonly AccountItem[];
      readonly selectedDid: string | undefined;
      readonly signedOut: boolean;
      readonly giving: boolean;
    };

/** Signing in on this device from another Pol city already signed in on this browser. */
export type SameLogin =
  | { readonly step: "enter"; readonly busy: boolean }
  | {
      readonly step: "ready";
      readonly city: VerifiedCity;
      readonly loginUrl: string;
      readonly expectedDid: string | undefined;
      readonly accountLabel: string | undefined;
    }
  | {
      readonly step: "waiting";
      readonly city: VerifiedCity;
      readonly loginUrl: string;
      readonly expectedDid: string | undefined;
    }
  | {
      readonly step: "done";
      readonly did: string;
      readonly city: VerifiedCity;
    };
