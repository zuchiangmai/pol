import type { InternalRoute } from "@pol/contract/routes";
import type { MainProps, Source } from "@pol/ui";
import type { Echo, EchoEventReport, EchoModel, EchoPref, EchoRecap } from "../model.ts";
import type { EchoStoreProps } from "./store.ts";

export type ShareCardRatio = "card" | "og";

export interface EchoFace {
  readonly hooks: { readonly echo: Source<Echo>; readonly pref: Source<EchoPref>; readonly recap: Source<EchoRecap> };
  readonly setPref: EchoModel["setPref"];
  readonly saveSeed: EchoModel["saveSeed"];
  readonly saveWatch: EchoModel["saveWatch"];
  readonly saveEventStructure: EchoModel["saveEventStructure"];
  readonly addLink: EchoModel["addLink"];
  readonly judge: EchoModel["judge"];
  readonly revisit: EchoModel["revisit"];
  readonly keep: EchoModel["keep"];
  readonly saveNote: EchoModel["saveNote"];
  readonly publishNote: EchoModel["publishNote"];
  readonly suggest: EchoModel["suggest"];
  readonly listen: EchoModel["listen"];
  readonly listenWatch: EchoModel["listenWatch"];
  readonly stop: EchoModel["stop"];
  readonly refreshService: EchoModel["refreshService"];
  readonly setProviderKey: EchoModel["setProviderKey"];
  readonly saveCaps: EchoModel["saveCaps"];
  shareCard(report: EchoEventReport, ratio: ShareCardRatio): Promise<string>;
  keys(heard: (e: KeyboardEvent) => void): () => void;
  print(): void;
  /** Where the page's back goes: the safe `?from=` it was opened with, else `fallback`. */
  backTo(fallback: InternalRoute): InternalRoute;
}

export type EchoProps = MainProps<EchoFace, "echo"> & EchoStoreProps;
export type T = EchoProps["t"];
