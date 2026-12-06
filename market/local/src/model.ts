import type { Source } from "@pol/app-kit";

declare module "cordis" {
  interface Context {
    "model.local": LocalModel;
  }
}

export const LOCAL_KEEP = 200;
export const LOCAL_TEXT_MAX = 20_000;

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

export interface LocalModel {
  readonly sources: { readonly history: Source<readonly LocalEntry[]> };
  note(entry: Omit<LocalEntry, "id" | "at">): Promise<LocalEntry>;
  open(how: LocalOpen): Promise<LocalSession>;
}
