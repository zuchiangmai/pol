import type { MainProps, Source, SourceHook } from "@pol/ui";
import type { AppWait } from "./missing.ts";
import type { Notes, NotesModel } from "./notes.ts";

export type Say = (key: string, params?: Readonly<Record<string, unknown>>) => string;

export interface Words {
  readonly os: Say;
  readonly log: Say;
}

export interface NotesFace {
  readonly hooks: { readonly notes: Source<Notes> };
  readonly write: NotesModel["write"];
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

export interface MissingFace {
  readonly hooks: { readonly appWait: Source<AppWait> };
  readonly back: () => void;
  readonly words: Words;
}

export type MissingProps = MainProps<MissingFace, "pol-shell">;
