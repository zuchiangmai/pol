import type { Source } from "@pol/app-kit/source";
import type { AppCommandBus } from "@pol/contract/app";
import type { LinkState } from "@pol/device";
import type { PageLink } from "@pol/ui-layout";
import type { ArtName } from "@pol/ui-theme/art";
import type { ReactNode } from "react";

declare module "@pol/ui" {
  interface ShellFactories {
    "city.bar": { scope: "root"; props: CityBarProps; inject: CityMarkFace; locale: "pol-shell" };
    "city.switcher": { scope: "root"; props: CitySwitcherProps; inject: CityMarkFace; locale: "pol-shell" };
    "city.search": { scope: "root"; inject: CitySearchFace; locale: "pol-shell" };
    "city.line": { scope: "root"; inject: CityMarkFace };
    "city.button": { scope: "root"; inject: CityMarkFace; locale: "pol-shell" };
  }
}

export type CityStanding = "coordinator" | "curator" | "resident" | "waiting" | "visitor";

export interface FoundCity {
  readonly did: string;
  readonly name: string;
  readonly origin: string;
  readonly about?: string;
  readonly handle?: string;
}

export type Flow = "both" | "send" | "sent" | "done" | "off" | "seek" | "wait";

export interface CityWord {
  readonly text: string;
  readonly tone: "quiet" | "busy" | "bad" | "dot";
}

export interface CityLine {
  readonly text: string;
  readonly flow: Flow;
  readonly progress?: number;
  readonly parked?: number;
}

export interface CityMark {
  readonly word: CityWord | undefined;
  readonly line: CityLine | undefined;
  readonly visit: "visitor" | "waiting" | undefined;
  readonly link: LinkState;
}

export interface OtherCity {
  readonly did: string;
  readonly name: string;
  readonly standing: CityStanding | undefined;
  readonly fresh: boolean;
  readonly member: boolean;
  readonly closed?: number;
}

export type Wrong = "address" | "name";

export interface CitySheet {
  readonly open: boolean;
  readonly here: { readonly did: string; readonly name: string };
  readonly standing: CityStanding | undefined;
  readonly others: readonly OtherCity[];
  readonly note: string | undefined;
  readonly held: boolean;
  readonly visiting: boolean;
  readonly signedOut?: boolean;
  readonly manualJoin?: boolean;
  readonly waiting: boolean;
  readonly joining: boolean;
  readonly joinFailed: string | undefined;
  readonly found: readonly FoundCity[] | undefined;
  readonly wrong: Wrong | undefined;
  readonly going: boolean;
}

export interface CityModel {
  readonly sources: { readonly mark: Source<CityMark>; readonly sheet: Source<CitySheet> };
  open(): void;
  close(): void;
  go(did: string): void;
  forget(did: string): void;
  look(text: string): void;
  goTo(text: string): Promise<void>;
  pick(found: FoundCity): void;
  join(note?: string): Promise<void>;
  signIn?(): void;
  need(): void;
}

export type Say = (key: string, params?: Readonly<Record<string, unknown>>) => string;

export interface SwitchApp {
  readonly publisher?: string;
  readonly id: string;
  readonly name: string;
  readonly title: string;
  readonly icon: string;
  readonly color: string;
  readonly path: string;
  readonly for: readonly string[];
}

export interface CityWords {
  readonly os: Say;
  readonly kernel: Say;
  readonly passport: Say;
  readonly "pol-passport": Say;
}

export interface CitySearchFace {
  readonly openCommand: () => void;
  readonly shortcut: string;
  readonly shortcutKeys: string;
}

export interface CityMarkFace {
  readonly hooks: {
    readonly mark: Source<CityMark>;
    readonly switchApps: Source<readonly SwitchApp[]>;
    readonly navigation: Source<readonly PageLink[]>;
    readonly sheet: Source<CitySheet>;
    readonly viewportWidth: Source<number>;
  };
  readonly words: CityWords;
  readonly open: () => void;
  readonly need: () => void;
  readonly back: () => void;
  readonly preload?: (appName: string) => void;
  readonly activate?: (appName: string) => void;
  readonly openCommand?: () => void;
  readonly shortcut?: string;
}

export type BarPicture =
  | { readonly art: ArtName; readonly ground?: string }
  | { readonly app: { readonly icon: string; readonly color: string } | undefined };

export interface CityBarProps {
  readonly title: string;
  readonly subTitle?: string;
  readonly picture: BarPicture;
  readonly named?: boolean;
  readonly goBack?: boolean | string | (() => void);
  readonly splitAt?: number;
  readonly backLabel?: string;
  readonly flow?: boolean;
  readonly actions?: ReactNode;
}

export interface CitySwitcherProps extends Omit<CityBarProps, "actions" | "flow"> {
  readonly compact?: boolean;
}

export interface CitySheetFace extends Omit<CityModel, "sources" | "open"> {
  readonly hooks: { readonly sheet: Source<CitySheet> };
  readonly words: CityWords;
}

export interface CitySheetUi {
  typed: string;
  joinNote?: string;
}

export const searchNames = ["events", "who", "archive", "bulletin", "post", "demos"] as const;
export type SearchName = (typeof searchNames)[number];
export type WatchSearch = (name: SearchName, notify: (dirty: boolean, syncing: boolean) => void) => () => void;

export interface CommandPaletteFace {
  readonly watchSearch: WatchSearch;
  readonly chatHome?: () => boolean;
  readonly searchBus: () => AppCommandBus | undefined;
  readonly hooks: {
    readonly commandOpen: Source<boolean>;
    readonly mark: Source<CityMark>;
    readonly switchApps: Source<readonly SwitchApp[]>;
    readonly navigation: Source<readonly PageLink[]>;
  };
  readonly close: () => void;
  readonly shortcut: string;
  readonly preload?: (appName: string) => void;
}

export interface CommandPaletteUi {
  query: string;
  active: string;
}
