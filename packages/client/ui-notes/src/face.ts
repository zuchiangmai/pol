import type { NoteRow, Notes } from "@pol/app-notes";
import type { ActionOutcome } from "@pol/contract/outcome";
import type { MainProps, Source, SourceHook } from "@pol/ui";
import type { AppWait } from "./missing.ts";

export type { NoteRow, Notes };

export type Say = (key: string, params?: Readonly<Record<string, unknown>>) => string;

export interface Words {
  readonly os: Say;
  readonly log: Say;
}

export interface NotesFace {
  readonly hooks: { readonly notes: Source<Notes> };
  readonly write: (text: string) => Promise<ActionOutcome<{ readonly written: boolean }>>;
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
