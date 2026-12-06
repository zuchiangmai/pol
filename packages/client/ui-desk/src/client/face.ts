import type { EntryProps, Source } from "@pol/ui";
import type { DeskModel } from "../model.ts";
import type { NowFeed } from "./now-rules.ts";
import type { DeskStoreProps } from "./store.ts";

export type Say = (key: string, params?: Readonly<Record<string, unknown>>) => string;

export interface DeskFace extends DeskModel {
  readonly hooks: DeskModel["hooks"] & {
    readonly now: Source<NowFeed>;
  };
  readonly words: { readonly os: Say; readonly passport: Say; readonly hall: Say; readonly kernel: Say };
}

export type DeskProps = EntryProps<"main", DeskFace, never, "pol-shell"> & DeskStoreProps;
