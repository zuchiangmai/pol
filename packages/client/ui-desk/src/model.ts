import type { Audience } from "@pol/contract/market";
import type { Source } from "@pol/contract/source";
import type { DeskMark } from "@pol/ui-kit/desk-card";
import type { ReactNode } from "react";
import type { CardSize } from "./tiles.ts";

/**
 * What the home hands a widget it draws: the size to draw at, which follows the widget's shape and the screen; its
 * app's mark and the widget's own name, which the widget's head (`DeskHead`) draws inside it; and `choice`, the value
 * of the option the person chose it shows (DeskWidget `choose`), absent while they chose none. The home draws no
 * words over or under a widget.
 */
export interface DeskWidgetOwner {
  readonly size: CardSize;
  readonly mark: DeskMark;
  readonly name: string;
  readonly choice?: string;
}

/** One thing a widget may be set to show, as its app names it: a topic, a Season, a part of the city. */
export interface WidgetOption {
  readonly value: string;
  readonly label: string;
  /** A few words under the label: how much it holds, whom it covers. */
  readonly note?: string;
}

/**
 * What a widget lets the person choose it shows, as iPhone's Edit Widget does: the question 编辑小组件 asks, and the
 * options its app has now, read from the app's own records. The first is what the widget shows while none is chosen,
 * and what it shows again when the one chosen is gone.
 */
export interface WidgetChoose {
  readonly question: () => string;
  readonly options: Source<readonly WidgetOption[]>;
}

/**
 * A widget's shape on a computer's page of four columns: small is one cell, medium two side by side, large two by
 * two, wide three side by side, row the whole row. On a phone, small is two columns by two rows, large four by four,
 * and the others four by two.
 */
export type WidgetShape = "small" | "medium" | "large" | "wide" | "row";

/** The home's own pages: 活动, 分享, 城里, and 管理, which only the city's coordinators see. */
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

/**
 * What every widget's registration carries in its face, beside its own: what the widget says of itself. A widget is
 * registered into `desk.widget` with the ID `<app's name>/<the widget's name>`, its name as the label and its order.
 */
export interface DeskWidgetFace {
  readonly widget: DeskWidget;
}

/**
 * What a home hands its sheet of widgets to add (desk.edit) while the person edits it: whether the sheet is open, the
 * page a widget is added to, and what to do with a choice.
 */
export interface DeskEditOwner {
  readonly open: boolean;
  readonly close: () => void;
  /** The page's name a widget added now goes on. */
  readonly target: string;
  readonly offers: readonly WidgetOffer[];
  /** The apps on the home, whose widgets the sheet lists under each app's name and mark. */
  readonly apps: readonly DeskEditApp[];
  /** For a widget on the home, the name of the page it stands on. */
  readonly placedOn: (id: string) => string | undefined;
  /** Puts widget `id` on the home at `shape`. */
  readonly add: (id: string, shape: WidgetShape) => void;
  /** The shapes widget `id` may be added at on this screen, one for each footprint, from the smallest. */
  readonly sizes: (id: string) => readonly WidgetShape[];
  /** Widget `id` drawn at `shape` as the home draws it, with its app's ground and mark, to be looked at. */
  readonly preview: (id: string, shape: WidgetShape) => ReactNode;
  /** Whether the home is a computer's, where the apps are listed beside their widgets as macOS's gallery does. */
  readonly wide: boolean;
}

/** An app the sheet of widgets lists: one installed, drawn by its tile, or a core one (护照, 数据舱) drawn by `look`. */
export interface DeskEditApp {
  readonly id: string;
  readonly name: string;
  readonly title: string;
  readonly look?: { readonly icon: string; readonly color: string };
}

/** A widget the home can draw, as it reads the widgets registered: whose it is, what it is called and says of itself. */
export interface WidgetOffer extends DeskWidget {
  /** `<app's name>/<the widget's name>`. */
  readonly id: string;
  /** The name of the app whose widget it is. */
  readonly app: string;
  readonly name: string;
  readonly order: number;
  /** Where it stands on the home: the value of the option the person chose it shows. */
  readonly choice?: string;
}

/**
 * The places the desktop leaves, as dsh's SlotMap names a slot: `desk.widget`, where each app registers its widgets
 * and the home draws each one in its place; and `desk.edit`, where the sheet of widgets to add is drawn, loaded apart
 * from the home since only someone editing it needs it.
 */
export interface DeskPlaces {
  "desk.widget": { kind: "list"; scope: "root"; owner: DeskWidgetOwner };
  "desk.edit": { kind: "list"; scope: "root"; owner: DeskEditOwner };
}

declare module "../../../ui/node_modules/@deepseek-ai/dsh-client-ui-slots/lib/types/index.js" {
  interface SlotMap {
    "desk.widget": { kind: "list"; scope: "root"; owner: DeskWidgetOwner };
    "desk.edit": { kind: "list"; scope: "root"; owner: DeskEditOwner };
  }
}
