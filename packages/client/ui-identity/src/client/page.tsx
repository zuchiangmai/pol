// The frame every identity page stands in: the parts library's shell page
// (@pol/ui-kit/page-bar) with its bar (the way back, the seal, the page's
// name) and the page's body under it. The places for the city's mark and the
// city's line are the city's row's to fill (ui-city's factories city.bar and
// city.line); until that row draws them, they are empty here, as on 日志.
//
// Also what the row's registrations share (index.ts): the words of V0.2's
// domains the pages say beside the identity's own (`t`, pol-identity), bound
// by the locale so their translations apply; and the way back.

import type { RegistrationStatus } from "@pol/device";
import type { Source, SourceHook } from "@pol/ui";
import { PageBar, Picture, ShellPage } from "@pol/ui-kit/page-bar";
import type { PanelInfo } from "@pol/ui-layout";
import { backTitle } from "@pol/ui-layout/back";
import type { ReactNode } from "react";
import "./identity.css";

/** One domain's words, as the locale binds it: a source sentence in, the person's words out. */
export type Say = (key: string, params?: Readonly<Record<string, unknown>>) => string;

/** The V0.2 domains whose sentences the identity pages say, and the shell's own (pol-shell). */
export interface Words {
  readonly kernel: Say;
  readonly identity: Say;
  readonly hall: Say;
  readonly kiln: Say;
  readonly health: Say;
  readonly "pol-shell": Say;
}

/** What every identity page is handed beside its own: the way back, and the words. */
export interface Chrome {
  /** One step back when the page was opened from another of the shell's pages, else the desktop (ctx.layout back). */
  readonly back: () => void;
  readonly words: Words;
}

/**
 * What a button that needs the city's answer is given (city.css .net): it is off while the city cannot be reached
 * (the standard kit's useLink), and while the directory has lost the identity on this device it asks for the
 * recovery key instead (ctx.registration).
 */
// A type, not an interface: a registration's hooks are read as a record of sources.
export type NetHooks = {
  readonly registration: Source<RegistrationStatus>;
};
export interface Net {
  /** Asks for the recovery key, to register the identity again (ctx.registration need). */
  readonly need: () => void;
}

/** The city's name as the pages say it: 本城 while it has none. */
export const cityName = (name: string, words: Words): string => name || words["pol-shell"]("本城");

export interface IdentityPageProps {
  readonly title: string;
  readonly usePanelInfo: SourceHook<PanelInfo>;
  readonly back: () => void;
  readonly children?: ReactNode;
}

export function IdentityPage({ title, usePanelInfo, back, children }: IdentityPageProps): ReactNode {
  const label = usePanelInfo((info) => backTitle(info));
  return <ShellPage bar={<PageBar title={title} picture={<Picture art="seal" />} back={{ label, go: back }} />}>{children}</ShellPage>;
}
