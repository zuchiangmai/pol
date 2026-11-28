// What 现场's registrations hand their components (index.ts): the model's
// source and the minute as hooks, its actions with their refusals said in the
// person's words, and the one thing the page does on its side, which needs a
// timer and the page and so is the plugin's (following a room's summary while
// it is shown). Types only.

import type { MainProps, Source } from "@pol/ui";
import type { Live, LiveModel } from "../model.ts";
import type { LiveStoreProps } from "./store.ts";

export interface LiveFace {
  readonly hooks: {
    readonly live: Source<Live>;
    /** The time, told again every half minute: what is under way, today, over. */
    readonly now: Source<number>;
  };

  // The model's actions (model.ts), saying what they throw in the person's words.
  readonly say: LiveModel["say"];
  readonly like: LiveModel["like"];
  readonly hide: LiveModel["hide"];
  readonly restore: LiveModel["restore"];
  readonly seed: LiveModel["seed"];
  readonly collect: LiveModel["collect"];

  /**
   * The room of event `id` is shown: keep its summary fresh while the page can be seen (V0.2's watch), until what it
   * returns is called.
   */
  follow(id: string): () => void;
}

/**
 * What 现场's page is given, and its boxes in other apps' places. The owners hand `sub`, the event's ref (活动 for
 * events.says and events.live, 策展 for curate.review, market/events and market/curate model.ts), as `main`'s owner
 * hands the part of the address after the app.
 */
export type LiveProps = MainProps<LiveFace, "live">;
/** Props passed to LivePage in `main`, including its per-registration UI store. */
export type LivePageProps = LiveProps & LiveStoreProps;
export type T = LiveProps["t"];
