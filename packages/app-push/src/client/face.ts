// What 出品's registration hands its page (index.ts), and the props the page
// is drawn with: the model's source and actions, what the interface plugin
// does with the browser (reading a picked file, where the page is served),
// the words of the domains whose sentences the page says beside its own,
// and the state its `store` keeps (draft.ts).

import type { MainProps, Source, SourceHook } from "@pol/ui";
import type { Code, Push, PushModel } from "../model.ts";
import type { Draft, PushUi, Screen } from "./draft.ts";

/** One domain's words, as the locale binds it: a source sentence in, the person's words out. */
export type Say = (key: string, params?: Readonly<Record<string, unknown>>) => string;

/**
 * The domains whose sentences 出品 says besides its own (pol-push): V0.2's, where V0.2 said them, so their
 * translations apply, and the workshop's and the services', so the two pages say the same rows alike.
 */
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
  /** What reading or writing a record type means for the person, in V0.2's words (@pol/ui/perm). */
  readonly describe: (type: string, mode: "read" | "write") => { readonly text: string; readonly hot: boolean };
  /** Where the page is served: an installed app's pages are at <host>/<short name>. */
  readonly host: string;
  /** Reads a picked app file, and what its manifest says. */
  readonly readFile: (file: File) => Promise<Code>;
  readonly publish: PushModel["publish"];
  readonly release: PushModel["release"];
  readonly withdraw: PushModel["withdraw"];
}

/** What the page's store hands it: the state, as a hook, and its actions (draft.ts). */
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
