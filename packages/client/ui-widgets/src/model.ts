import type { Audience } from "@pol/contract/market";
import type { Source } from "@pol/contract/source";
import type { DeskMark } from "@pol/ui-kit/desk-card";
import type { ReactNode } from "react";
import type { CardSize } from "./tiles.ts";

export interface DeskWidgetOwner {
  readonly size: CardSize;
  readonly mark: DeskMark;
  readonly name: string;
  readonly choice?: string;
}

export interface DeskQuickOwner {
  readonly mark: DeskMark;
  readonly name: string;
  readonly choice?: string;
  readonly item?: string;
  readonly close: () => void;
  readonly go: (href: string) => void;
}

/** One thing a widget may be set to show, as its app names it: a topic, a Season, a part of the city. */
export interface WidgetOption {
  readonly value: string;
  readonly label: string;
  /** A few words under the label: how much it holds, whom it covers. */
  readonly note?: string;
}

export interface WidgetChoose {
  readonly question: () => string;
  readonly options: Source<readonly WidgetOption[]>;
}

export type WidgetShape = "small" | "medium" | "large" | "wide" | "row";

export type HomePageId = "events" | "share" | "city" | "admin";

/** What a widget says of itself, beside its name (the registration's label) and its place among others (its order). */
export interface DeskWidget {
  readonly shape: WidgetShape;
  /** The other shapes the person may give it while they edit the home; without them it keeps its own. */
  readonly shapes?: readonly WidgetShape[];
  /** What it shows, in a few words, said in the 添加小组件 sheet. */
  readonly what: () => string;
  /** The page it stands on until the person edits the home; without one it is only in the sheet. */
  readonly page?: HomePageId;
  /** Whom it is for, as a listing says it (forPerson); empty or absent: everyone. */
  readonly for?: readonly Audience[];
  /** What the person may choose it shows (编辑小组件); without it, it shows one thing. */
  readonly choose?: WidgetChoose;
}

export interface DeskWidgetFace {
  readonly widget: DeskWidget;
}

export interface DeskEditOwner {
  readonly open: boolean;
  readonly close: () => void;
  readonly target: string;
  readonly offers: readonly WidgetOffer[];
  readonly apps: readonly DeskEditApp[];
  readonly placedOn: (id: string) => string | undefined;
  readonly add: (id: string, shape: WidgetShape) => void;
  readonly sizes: (id: string) => readonly WidgetShape[];
  readonly preview: (id: string, shape: WidgetShape) => ReactNode;
  readonly wide: boolean;
}

export interface DeskEditApp {
  readonly id: string;
  readonly name: string;
  readonly title: string;
  readonly look?: { readonly icon: string; readonly color: string };
}

export interface WidgetOffer extends DeskWidget {
  readonly id: string;
  readonly app: string;
  readonly name: string;
  readonly order: number;
  readonly choice?: string;
}

export interface DeskPlaces {
  "desk.widget": { kind: "list"; scope: "root"; owner: DeskWidgetOwner };
  "desk.quick": { kind: "list"; scope: "root"; owner: DeskQuickOwner };
  "desk.edit": { kind: "list"; scope: "root"; owner: DeskEditOwner };
}

declare module "@deepseek-ai/dsh-client-ui-slots" {
  interface SlotMap {
    "desk.widget": { kind: "list"; scope: "root"; owner: DeskWidgetOwner };
    "desk.quick": { kind: "list"; scope: "root"; owner: DeskQuickOwner };
    "desk.edit": { kind: "list"; scope: "root"; owner: DeskEditOwner };
  }
}
