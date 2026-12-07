import { unwrapOutcome } from "@pol/app-kit";
import { describe } from "@pol/locale/perm";
import type { MainProps, Source, SourceHook } from "@pol/ui";
import { bindCommands, defineStore } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { Change, Code, NewApp, Push, PushModel } from "../model.ts";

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
  readonly publish: (app: NewApp) => Promise<string>;
  readonly release: (id: string, change: Change) => Promise<void>;
  readonly withdraw: (id: string, ok: boolean) => Promise<void>;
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

export type Screen =
  | { readonly kind: "list" }
  | { readonly kind: "new" }
  | { readonly kind: "app"; readonly id: string }
  | { readonly kind: "edit"; readonly id: string };

export interface Draft {
  readonly code: Code | undefined;
  readonly name: string;
  readonly title: string;
  readonly summary: string;
  readonly category: string;
  readonly version: string;
  readonly color: string;
  readonly icon: string;
  readonly notes: string;
  readonly error: string | undefined;
}

export interface PushUi {
  screen: Screen;
  draft: Draft;
}

export const BLANK: Draft = {
  code: undefined,
  name: "",
  title: "",
  summary: "",
  category: "工具",
  version: "0.1.0",
  color: "blue",
  icon: "a-sheet",
  notes: "",
  error: undefined,
};

export const pushStore = () =>
  defineStore({
    init: (): PushUi => ({ screen: { kind: "list" }, draft: BLANK }),
    actions: {
      open(state, screen: Screen) {
        state.screen = screen;
      },
      start(state, screen: Screen, draft: Draft) {
        state.screen = screen;
        state.draft = draft;
      },
      write(state, patch: Partial<Omit<Draft, "error">>) {
        state.draft = { ...state.draft, ...patch, error: undefined };
      },
      fail(state, error: string) {
        state.draft = { ...state.draft, error };
      },
    },
  });

export function pushFace(ctx: Context, model: PushModel): () => PushFace {
  const words = Object.fromEntries(DOMAINS.map((d) => [d, ctx.locale.bind(d) as Say])) as PushFace["words"];
  const cmds = bindCommands(model.commands, "pol-push");
  return () => ({
    hooks: model.sources,
    words,
    describe,
    host: globalThis.location?.host ?? "",
    readFile: async (file) => {
      const text = await file.text();
      const res = await unwrapOutcome(cmds.inspect({ name: file.name, code: text }));
      return { file: res.file, size: file.size, text, manifest: res.manifest };
    },
    publish: async (next) => (await unwrapOutcome(cmds.publish(next))).id,
    release: async (id, change) => {
      const { code, ...rest } = change;
      await unwrapOutcome(cmds.release({ app: id, ...rest, ...(code !== undefined ? { code } : {}) }));
    },
    withdraw: async (id, ok) => {
      await unwrapOutcome(cmds.unpublish({ app: id, withdraw: ok }));
    },
  });
}

export type PushStore = ReturnType<typeof pushStore>;
