import { normalizeChunkPath } from "@pol/contract/market";
import { describe } from "@pol/locale/perm";
import type { MainProps, Source, SourceHook } from "@pol/ui";
import { bindUnwrappedCommands, defineStore } from "@pol/ui/helpers";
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
  readonly readFiles?: ((files: readonly File[]) => Promise<Code>) | undefined;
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

const ENTRY_NAMES = new Set(["index.js", "client.js", "main.js", "index.mjs", "client.mjs", "main.mjs"]);

function entryOrder(files: readonly File[]): File[] {
  const rank = (name: string): number => {
    const lower = name.toLowerCase();
    if (ENTRY_NAMES.has(lower)) return 0;
    if (!/[.-]chunk[.-]/i.test(lower)) return 1;
    return 2;
  };
  return [...files].sort((a, b) => rank(a.name) - rank(b.name));
}

export function pushFace(ctx: Context, model: PushModel): () => PushFace {
  const words = Object.fromEntries(DOMAINS.map((d) => [d, ctx.locale.bind(d) as Say])) as PushFace["words"];
  const cmds = bindUnwrappedCommands(model.commands, "pol-push");
  const inspectOne = async (file: File): Promise<Code> => {
    const text = await file.text();
    const res = await cmds.inspect({ name: file.name, code: text });
    return { file: res.file, size: file.size, text, manifest: res.manifest };
  };
  const inspectMany = async (files: readonly File[]): Promise<Code> => {
    if (files.length <= 1) return inspectOne(files[0] as File);
    const ordered = entryOrder(files);
    const entries = await Promise.all(ordered.map(async (f) => ({ file: f, text: await f.text() })));
    const totalSize = entries.reduce((sum, item) => sum + item.file.size, 0);
    for (let i = 0; i < entries.length; i++) {
      const candidate = entries[i] as { file: File; text: string };
      const chunks: Record<string, string> = {};
      let okPaths = true;
      for (let j = 0; j < entries.length; j++) {
        if (i === j) continue;
        const other = entries[j] as { file: File; text: string };
        const norm = normalizeChunkPath(other.file.name);
        if (!norm || norm in chunks) {
          okPaths = false;
          break;
        }
        chunks[norm] = other.text;
      }
      if (!okPaths) continue;
      const res = await cmds.inspect({ name: candidate.file.name, code: candidate.text, chunks });
      if (res.manifest) {
        return { file: res.file, size: totalSize, text: candidate.text, chunks, manifest: res.manifest };
      }
    }
    const first = entries[0] as { file: File; text: string };
    return { file: first.file.name, size: totalSize, text: first.text, manifest: undefined };
  };
  return () => ({
    hooks: model.sources,
    words,
    describe,
    host: globalThis.location?.host ?? "",
    readFile: inspectOne,
    readFiles: inspectMany,
    publish: async (next) => (await cmds.publish(next)).id,
    release: async (id, change) => {
      const { code, chunks, ...rest } = change;
      await cmds.release({
        app: id,
        ...rest,
        ...(code !== undefined ? { code } : {}),
        ...(chunks !== undefined ? { chunks } : {}),
      });
    },
    withdraw: async (id, ok) => {
      await cmds.unpublish({ app: id, withdraw: ok });
    },
  });
}

export type PushStore = ReturnType<typeof pushStore>;
