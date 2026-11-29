import type { MainProps, Source, SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";
import type { LogBook, LogExportKind, LogImport, LogModel, LogSigner } from "../model.ts";

/** How many rows the list shows at first, and adds each time (V0.2's page.js). */
export const PAGE = 200;

/** A file to save, shown to copy instead where the page may not download (it is in a frame). */
export interface Dump {
  readonly name: string;
  readonly text: string;
}

interface Scrolled {
  list: number;
  frame: number;
}

export interface LogFace {
  readonly hooks: { readonly book: Source<LogBook> };
  /** A kind of record as people say it: V0.2's word for its class, else the title of the app here that signs it, else its class. */
  readonly kindOf: (type: string, signer: LogSigner | undefined) => string;
  readonly scrolled: Scrolled;
  readonly json: LogModel["json"];
  readonly check: LogModel["check"];
  readonly give: LogModel["give"];
  readonly take: LogModel["take"];
  /** Reads a file the person picked: every record is checked before it is kept. */
  readonly importFile: (file: File) => Promise<LogImport>;
  readonly importText: LogModel["importText"];
  /** Writes the file of `kind`, named `name`, and downloads it; its name and text when the page may not download it. */
  readonly exportFile: (kind: LogExportKind, name: string) => Promise<Dump | undefined>;
  /** Copies `text`; false when the browser would not. */
  readonly copy: (text: string) => Promise<boolean>;
}

interface LogUi {
  type: string;
  limit: number;
}

/** The store's declaration; made once for each registration of the page (a handle is not kept at module level). */
export const logStore = () =>
  defineStore({
    init: (): LogUi => ({ type: "", limit: PAGE }),
    actions: {
      pick(state, type: string) {
        state.type = type;
        state.limit = PAGE;
      },
      drop(state) {
        state.type = "";
      },
      more(state) {
        state.limit += PAGE;
      },
    },
  });

interface LogStoreProps {
  readonly useStore: SourceHook<LogUi>;
  readonly actions: {
    readonly pick: (type: string) => void;
    readonly drop: () => void;
    readonly more: () => void;
  };
}

export type LogProps = MainProps<LogFace, "log"> & LogStoreProps;
