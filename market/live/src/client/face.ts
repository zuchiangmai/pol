import type { InternalRoute } from "@pol/contract/routes";
import type { MainProps, Source } from "@pol/ui";
import type { Live, LiveEvent, LiveModel, Room } from "../model.ts";
import type { LiveStoreProps } from "./store.ts";

export interface LiveFace {
  readonly hooks: {
    readonly live: Source<Live>;
    /** The time, told again every half minute: what is under way, today, over. */
    readonly now: Source<number>;
  };

  readonly say: LiveModel["say"];
  readonly like: LiveModel["like"];
  readonly hide: LiveModel["hide"];
  readonly restore: LiveModel["restore"];
  readonly mark: LiveModel["mark"];
  readonly unmark: LiveModel["unmark"];
  readonly seed: LiveModel["seed"];
  readonly seal: LiveModel["seal"];
  readonly draftAbout: LiveModel["draftAbout"];

  /**
   * The room of event `id` is shown: keep its summary fresh while the page can be seen (V0.2's watch), until what it
   * returns is called.
   */
  follow(id: string): () => void;

  /** Where the page's back button goes: the safe `?from=` it was opened with, else `fallback`. */
  backTo(fallback: InternalRoute): InternalRoute;
}

/**
 * What 现场's page is given, and its boxes in other apps' places. The owners hand `sub`, the event's ref (活动 for
 * its events.* places, 策展 for curate.review, market/events and market/curate model.ts), as `main`'s owner
 * hands the part of the address after the app.
 */
export type LiveProps = MainProps<LiveFace, "live">;
/** Props passed to LivePage in `main`, including its per-registration UI store. */
export type LivePageProps = LiveProps & LiveStoreProps;
/** The page of one event's room: the event and its room, read. */
export type RoomProps = LivePageProps & { readonly e: LiveEvent; readonly room: Room };
export type T = LiveProps["t"];
