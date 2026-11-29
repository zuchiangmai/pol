import { base32Encode, sha256, utf8 } from "@pol/zu";

/** One review of an event, as signed: approved (`ok`) or rejected. */
export interface ReviewWord {
  readonly id: string;
  readonly by: string;
  readonly at: number;
  readonly ok: boolean;
  /** The event's title; empty when its record is not held. */
  readonly title: string;
}

/** One word about an app in the city's workshop: a default install or a takedown, or its undoing (`ok: false`). */
export interface AppWord {
  readonly id: string;
  readonly by: string;
  readonly at: number;
  readonly what: "default" | "takedown";
  readonly ok: boolean;
  /** The app's ID. */
  readonly app: string;
  /** The app's title as its listing in the city says; empty for an app with no listing here (one that came with pol). */
  readonly name: string;
}

export interface Elsewhere {
  readonly reviews: readonly ReviewWord[];
  readonly apps: readonly AppWord[];
}

/** An app's ID: the hash of its publisher's DID and its short name, base32, 26 characters (zumind 0107; @pol/device market.ts appId). */
export const appIdOf = (publisher: string, name: string): string => base32Encode(sha256(utf8(`${publisher}\u0000${name}`))).slice(0, 26);

export const APP_TYPES = { default: "app/default", takedown: "app/takedown" } as const;
