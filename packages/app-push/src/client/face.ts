import type { MainProps, Source, SourceHook } from "@pol/ui";
import type { Code, Push, PushModel } from "../model.ts";
import type { Draft, PushUi, Screen } from "./draft.ts";

export type Say = (key: string, params?: Readonly<Record<string, unknown>>) => string;

export const DOMAINS = [
  "kiln",
  "kernel",
  "embassy",
  "garden",
  "identity",
  "events",
  "hall",
  "os",
  "health",
  "echo",
  "podcast",
  "pol-workshop",
  "pol-services",
] as const;
export type Domain = (typeof DOMAINS)[number];

export interface PushFace {
  readonly hooks: { readonly push: Source<Push> };
  readonly words: Readonly<Record<Domain, Say>>;
  readonly describe: (type: string, mode: "read" | "write") => { readonly text: string; readonly hot: boolean };
  readonly host: string;
  readonly readFile: (file: File) => Promise<Code>;
  readonly publish: PushModel["publish"];
  readonly release: PushModel["release"];
  readonly withdraw: PushModel["withdraw"];
}

export interface PushStoreProps {
  readonly useStore: SourceHook<PushUi>;
  readonly actions: {
    readonly open: (screen: Screen) => void;
    readonly start: (screen: Screen, draft: Draft) => void;
    readonly write: (patch: Partial<Omit<Draft, "error">>) => void;
    readonly fail: (error: string) => void;
  };
}

export type PushProps = MainProps<PushFace, "pol-push"> & PushStoreProps;
