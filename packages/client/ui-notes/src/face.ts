import type { MainProps, Source, SourceHook } from "@pol/ui";
import type { AppWait } from "./missing.ts";
import type { Notes, NotesModel } from "./notes.ts";

/** One domain's words, as the locale binds it: a source sentence in, the person's words out. */
export type Say = (key: string, params?: Readonly<Record<string, unknown>>) => string;

/** The V0.2 domains whose sentences these pages say: os (返回桌面, 前往工坊…) and log (日志, 暂无记录). */
export interface Words {
  readonly os: Say;
  readonly log: Say;
}

/** What 日志's registration hands its page. */
export interface NotesFace {
  readonly hooks: { readonly notes: Source<Notes> };
  readonly write: NotesModel["write"];
  /** The bar's way back (ctx.layout back). */
  readonly back: () => void;
  readonly words: Words;
}

interface NotesStoreProps {
  readonly useStore: SourceHook<{ readonly draft: string }>;
  readonly actions: {
    readonly type: (text: string) => void;
    readonly sent: () => void;
  };
}

export type NotesProps = MainProps<NotesFace, "pol-shell"> & NotesStoreProps;

/** What the registration of the page for an address that leads nowhere hands it. */
export interface MissingFace {
  readonly hooks: { readonly appWait: Source<AppWait> };
  /** The bar's way back (ctx.layout back). */
  readonly back: () => void;
  readonly words: Words;
}

export type MissingProps = MainProps<MissingFace, "pol-shell">;
