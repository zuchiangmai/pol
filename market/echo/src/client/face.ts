// Props contracts handed to `@pol-market/echo`'s React components by `client/index.ts`.
// Browser-touching capabilities (canvas share card, keyboard shortcuts, print) live in
// `client/index.ts` `apply` and enter components strictly as typed props.

import type { MainProps, Source } from "@pol/ui";
import type { Echo, EchoEventReport, EchoModel, EchoPref } from "../model.ts";
import type { EchoStoreProps } from "./store.ts";

export type ShareCardRatio = "card" | "og";

export interface EchoFace {
  readonly hooks: { readonly echo: Source<Echo>; readonly pref: Source<EchoPref> };
  readonly setPref: EchoModel["setPref"];
  readonly saveSeed: EchoModel["saveSeed"];
  readonly addLink: EchoModel["addLink"];
  readonly judge: EchoModel["judge"];
  readonly revisit: EchoModel["revisit"];
  readonly keep: EchoModel["keep"];
  readonly saveNote: EchoModel["saveNote"];
  readonly publishNote: EchoModel["publishNote"];
  readonly suggest: EchoModel["suggest"];
  readonly listen: EchoModel["listen"];
  readonly stop: EchoModel["stop"];
  readonly refreshService: EchoModel["refreshService"];
  readonly setProviderKey: EchoModel["setProviderKey"];
  readonly saveCaps: EchoModel["saveCaps"];
  shareCard(report: EchoEventReport, ratio: ShareCardRatio): Promise<string>;
  keys(heard: (e: KeyboardEvent) => void): () => void;
  print(): void;
}

export type EchoProps = MainProps<EchoFace, "echo"> & EchoStoreProps;
export type T = EchoProps["t"];

export interface BlockFace {
  readonly hooks: { readonly echo: Source<Echo> };
  readonly addLink: EchoModel["addLink"];
}

export type BlockProps = MainProps<BlockFace, "echo">;
