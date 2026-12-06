import type { CardAvatar } from "@pol/app-kit";

interface IdentityCardOwner {
  readonly did: string;
}

declare module "../../../ui/node_modules/@deepseek-ai/dsh-client-ui-slots/lib/types/index.js" {
  interface SlotMap {
    "app-hall.card": { kind: "list"; scope: "root"; owner: IdentityCardOwner };
  }
}

export interface IdentityConfig {
  readonly directory: string;
  readonly dev: boolean;
  readonly host: string;
}

export type RecoveryState = "unsaved" | "kept" | "saved" | "elsewhere";

export type RecoveryCheck = "saved" | "empty" | "no-match";

export interface Person {
  readonly did: string;
  readonly nickname?: string | null;
  readonly avatar?: CardAvatar | null;
  readonly name: string | null;
  readonly handle: string | null;
  readonly publicKey: string;
  readonly recovery: RecoveryState;
  readonly due: boolean;
  readonly checked: number | null;
  readonly snooze: boolean;
}

export interface AccountItem {
  readonly did: string;
  readonly nickname?: string | null;
  readonly name: string | null;
  readonly handle: string | null;
  readonly recovery: RecoveryState;
  readonly current: boolean;
}

export type NameCheck = "bad" | "taken" | "free" | "unknown";

export interface MakeFailure {
  readonly made: boolean;
  readonly word: string | undefined;
  readonly why: string;
}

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

export interface VerifiedCity {
  readonly did: string;
  readonly origin: string;
  readonly site: string;
  readonly name: string | undefined;
}

export type LoginRefusal = "framed" | "same-origin" | "unverified" | "unreachable";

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
