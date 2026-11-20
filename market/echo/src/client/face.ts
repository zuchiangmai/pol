// What 回声's registrations hand their components (index.ts): the model's
// sources as hooks, its actions with their refusals said in the person's
// words, and what the page does on its side, which touches the browser and so
// is done in the plugin's apply (drawing the share card on a canvas, hearing
// the review sheet's keys). Types only.

import type { MainProps, Source } from "@pol/ui";
import type { Echo, EchoModel, EchoPref, EchoTheatre } from "../model.ts";

export interface EchoFace {
  readonly hooks: { readonly echo: Source<Echo>; readonly pref: Source<EchoPref> };

  // The model's actions (model.ts), saying what they throw in the person's words.
  readonly setPref: EchoModel["setPref"];
  readonly setCat: EchoModel["setCat"];
  readonly note: EchoModel["note"];
  readonly keep: EchoModel["keep"];
  readonly listen: EchoModel["listen"];
  readonly stop: EchoModel["stop"];
  readonly verdict: EchoModel["verdict"];
  readonly suggest: EchoModel["suggest"];
  readonly addLink: EchoModel["addLink"];
  readonly saveSettings: EchoModel["saveSettings"];

  // What the page does on its side.
  /** The event's share card, drawn: a PNG as a data URL. */
  shareCard(m: EchoTheatre): Promise<string>;
  /** Hears the page's keys until what it returns is called. */
  keys(heard: (e: KeyboardEvent) => void): () => void;
}

export type EchoProps = MainProps<EchoFace, "echo">;
export type T = EchoProps["t"];

/** What 回声's block on an event's page is handed (index.ts): the model's one source. */
export interface BlockFace {
  readonly hooks: { readonly echo: Source<Echo> };
}

/** Its props. The place's owner, 活动, hands `sub`, the event's ref, as `main`'s owner does (market/events model.ts EventsPlaces). */
export type BlockProps = MainProps<BlockFace, "echo">;
