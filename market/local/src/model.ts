import type { Source } from "@pol/app-kit";
import type { LocalCommands } from "./commands.ts";

declare module "cordis" {
  interface Context {
    "model.local": LocalModel;
  }
}

export const LOCAL_KEEP = 200;
export const LOCAL_TEXT_MAX = 20_000;
export const LOCAL_MAX_MB = 60;
export const LOCAL_MAX_BYTES = LOCAL_MAX_MB * 1_000_000;

export type LocalSpot = "" | "wait" | "on" | "none";
export type LocalChannelState = "opening" | "open" | "none" | "crowded";

export interface LocalPeer {
  readonly who: string;
  readonly name: string;
  readonly endpoint: string;
  readonly how?: string;
}

export interface LocalArrival {
  readonly who: string;
  readonly name: string;
  readonly data: Uint8Array;
  readonly via: string;
}

export interface LocalOpen {
  readonly topic: string;
  onPeers(peers: readonly LocalPeer[]): void;
  onGot(got: LocalArrival): void;
}

export interface LocalSession {
  place(where: { readonly code: string; readonly cell: string }): Promise<void>;
  send(endpoint: string, data: Uint8Array): Promise<string>;
  close(): void;
}

export interface LocalEntry {
  readonly id: string;
  readonly dir: "in" | "out";
  readonly at: number;
  readonly who: string;
  readonly name: string;
  readonly kind: "file" | "text";
  readonly file: string;
  readonly type: string;
  readonly size: number;
  readonly text: string;
  readonly via: string;
}

export interface LocalNearbyState {
  readonly state: LocalChannelState;
  readonly peers: readonly LocalPeer[];
  readonly busy: Readonly<Record<string, string>>;
  readonly code: string;
  readonly spot: LocalSpot;
  readonly receivedIds: readonly string[];
}

export interface LocalModel {
  readonly sources: {
    readonly history: Source<readonly LocalEntry[]>;
    readonly nearby: Source<LocalNearbyState>;
  };
  readonly commands: LocalCommands;
  note(entry: Omit<LocalEntry, "id" | "at">): Promise<LocalEntry>;
  open(how: LocalOpen): Promise<LocalSession>;
}
