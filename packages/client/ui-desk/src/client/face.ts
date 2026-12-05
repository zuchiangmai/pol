import type { EntryProps, Source } from "@pol/ui";
import type { DeskModel } from "../model.ts";
import type { NowFeed } from "./now-rules.ts";
import type { DeskStoreProps } from "./store.ts";

/** One domain's words, as the locale binds it: a source sentence in, the person's words out. */
export type Say = (key: string, params?: Readonly<Record<string, unknown>>) => string;

/** What the desk's own homes (经典 and 此刻) are handed: the desk's model, what 此刻 reads, and the words they say. */
export interface DeskFace extends DeskModel {
  readonly hooks: DeskModel["hooks"] & {
    /** What 此刻 reads while it is the home: the city's calendar, the archive's newest items, the minute it is now. */
    readonly now: Source<NowFeed>;
  };
  /**
   * The words of V0.2's shared domain (os), the passport's and 设置's (hall), which the desktop says as V0.2 said them,
   * and the kernel's (登录, as ui-identity's page is called).
   */
  readonly words: { readonly os: Say; readonly passport: Say; readonly hall: Say; readonly kernel: Say };
}

export type DeskProps = EntryProps<"main", DeskFace, never, "pol-shell"> & DeskStoreProps;
