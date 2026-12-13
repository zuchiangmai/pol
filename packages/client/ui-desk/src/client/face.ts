import type { EntryProps, Source } from "@pol/ui";
import type { DeskModel } from "../model.ts";
import type { NowFeed } from "./now-rules.ts";
import type { DeskStoreProps } from "./store.ts";

export interface DeskFace extends DeskModel {
  readonly hooks: DeskModel["hooks"] & {
    readonly now: Source<NowFeed>;
  };
}

export type DeskProps = EntryProps<"main", DeskFace, never, "pol-shell"> & DeskStoreProps;
