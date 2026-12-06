import { base32Encode, sha256, utf8 } from "@pol/zu";

export interface ReviewWord {
  readonly id: string;
  readonly by: string;
  readonly at: number;
  readonly ok: boolean;
  readonly title: string;
}

export interface AppWord {
  readonly id: string;
  readonly by: string;
  readonly at: number;
  readonly what: "default" | "takedown";
  readonly ok: boolean;
  readonly app: string;
  readonly name: string;
}

export interface Elsewhere {
  readonly reviews: readonly ReviewWord[];
  readonly apps: readonly AppWord[];
}

export const appIdOf = (publisher: string, name: string): string => base32Encode(sha256(utf8(`${publisher}\u0000${name}`))).slice(0, 26);

export const APP_TYPES = { default: "app/default", takedown: "app/takedown" } as const;
