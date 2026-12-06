import type { MainProps, Source, SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";
import type { LogBook, LogExportKind, LogImport, LogModel, LogSigner } from "../model.ts";

export const PAGE = 200;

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
  readonly kindOf: (type: string, signer: LogSigner | undefined) => string;
  readonly scrolled: Scrolled;
  readonly json: LogModel["json"];
  readonly check: LogModel["check"];
  readonly give: LogModel["give"];
  readonly take: LogModel["take"];
  readonly importFile: (file: File) => Promise<LogImport>;
  readonly importText: LogModel["importText"];
  readonly exportFile: (kind: LogExportKind, name: string) => Promise<Dump | undefined>;
  readonly copy: (text: string) => Promise<boolean>;
}

interface LogUi {
  type: string;
  limit: number;
}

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
