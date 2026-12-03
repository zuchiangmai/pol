import type { Source } from "@pol/app-kit/source";
import type { LinkState } from "@pol/device";
import type { ArtName } from "@pol/ui-theme/art";
import type { ReactNode } from "react";

declare module "@pol/ui" {
  interface ShellFactories {
    "city.bar": { scope: "root"; props: CityBarProps; inject: CityMarkFace; locale: "pol-shell" };
    "city.switcher": { scope: "root"; props: CitySwitcherProps; inject: CityMarkFace; locale: "pol-shell" };
    "city.line": { scope: "root"; inject: CityMarkFace };
    "city.button": { scope: "root"; inject: CityMarkFace; locale: "pol-shell" };
  }
}

export type CityStanding = "coordinator" | "curator" | "resident" | "waiting" | "visitor";

/** A city the city index found: its DID, name and site, and what else the index says of it. */
export interface FoundCity {
  readonly did: string;
  readonly name: string;
  /** Its site, such as https://polis.exe.xyz. */
  readonly origin: string;
  /** What the city says it is. */
  readonly about?: string;
  /** Its handle, such as polis.exe.xyz. */
  readonly handle?: string;
}

/**
 * How the line under a page's bar moves. The line is the road between this device (its start) and the city (its end,
 * under the city's mark): `both`, two lights crossing, while a first read fills the road from the city's end (sync.md,
 * set reconciliation); `send`, one light towards the city, while records of the person's are on their way; `sent`,
 * the road lit to the city for a moment once records said to be on their way have arrived; `done`, green for a moment
 * once a first read is over; `off`, a still dashed road with no way to the city; `seek`, the dashes walking towards
 * the city while a way that came back is not believed yet (steady.ts); `wait`, the road open but nothing leaving,
 * while the person's identity is not in the directory.
 */
export type Flow = "both" | "send" | "sent" | "done" | "off" | "seek" | "wait";

/**
 * The word beside the city's mark: how the way to the city stands (`bad` for something only the person can put
 * right), or a dot for something new in another city.
 */
export interface CityWord {
  readonly text: string;
  readonly tone: "quiet" | "busy" | "bad" | "dot";
}

/** The line under a page's bar. */
export interface CityLine {
  readonly text: string;
  readonly flow: Flow;
  /** A first read: how much of it is here, 0 to 1. */
  readonly progress?: number;
  /** Records written here that wait at this device's end of the road: there is no way to the city, or the queue is held. */
  readonly parked?: number;
}

/** What the city's mark, the desktop's city button and the line under a page's bar say. */
export interface CityMark {
  /** Undefined when there is nothing a person needs to know. */
  readonly word: CityWord | undefined;
  /** Undefined when the page is as new as the city and nothing is on its way. */
  readonly line: CityLine | undefined;
  /** The person is here as a visitor, or has asked to join and waits; undefined for a resident, or with no identity here. */
  readonly visit: "visitor" | "waiting" | undefined;
  /**
   * The way to the city as the page says it, held steady (steady.ts): `retrying` while a way that came back is not
   * believed yet. What `<html data-link>` says, for the parts that only need a style.
   */
  readonly link: LinkState;
}

/** Another city this device keeps (ctx.places, zumind 0157), as the sheet lists it. */
export interface OtherCity {
  readonly did: string;
  readonly name: string;
  /** How the person stands there, when known. */
  readonly standing: CityStanding | undefined;
  /** Something new there since the person last looked. */
  readonly fresh: boolean;
  /** The person lives there or waits to: it leaves the list only when they leave the city. */
  readonly member: boolean;
  /** When the city was closed (zumind 0184); absent while it is open. Closed cities come last. */
  readonly closed?: number;
}

/** What went wrong at the last 前往: an address that is no city's site, or a name no city has. */
export type Wrong = "address" | "name";

/** The city's sheet. */
export interface CitySheet {
  readonly open: boolean;
  /** This city: its DID, its name as the shell shows it (empty while it has none), what it says it is. */
  readonly here: { readonly did: string; readonly name: string };
  /** How the person stands here; undefined with no identity on this device. */
  readonly standing: CityStanding | undefined;
  /** The other cities kept here, in the order of the city list. */
  readonly others: readonly OtherCity[];
  /** How the link stands, said only when it is not as it should be. */
  readonly note: string | undefined;
  /** The directory lacks the person's identity and only they can put it back: a press on the note asks them. */
  readonly held: boolean;
  /** The person is a visitor and may ask to join. */
  readonly visiting: boolean;
  /** The person has no identity on this device and may sign in or register from the sheet. */
  readonly signedOut?: boolean;
  /** Joins to this city wait for a coordinator's review rather than admitting at once. */
  readonly manualJoin?: boolean;
  /** The person has asked to join and a coordinator has not let them in yet. */
  readonly waiting: boolean;
  /** A join asked for here is being signed. */
  readonly joining: boolean;
  /** Why the last join could not be signed. */
  readonly joinFailed: string | undefined;
  /** The cities the index found for what is typed; undefined while there are none. */
  readonly found: readonly FoundCity[] | undefined;
  readonly wrong: Wrong | undefined;
  /** A 前往 is under way. */
  readonly going: boolean;
}

/** The model of the city as the page shows it: its two sources, and what the sheet does. */
export interface CityModel {
  readonly sources: { readonly mark: Source<CityMark>; readonly sheet: Source<CitySheet> };
  /** Opens the city's sheet. */
  open(): void;
  close(): void;
  /** Shows another city kept here: the page loads again at its address. */
  go(did: string): void;
  /** Forgets a city the person only visited. */
  forget(did: string): void;
  /** What is typed in the sheet's field changed: the city index is asked a moment later. */
  look(text: string): void;
  /** 前往: to the city at an address, else the first other city the index finds for a name. */
  goTo(text: string): Promise<void>;
  /** Goes to a city the index found. */
  pick(found: FoundCity): void;
  /** Asks to join this city: signs the join, optionally carrying a brief self-introduction. */
  join(note?: string): Promise<void>;
  /** Opens the identity flow for someone signed out on this device. */
  signIn?(): void;
  /**
   * The person pressed something that needs their identity registered again (身份未注册, or a button that needs the
   * city's answer while it is not): the sheet closes, and whoever asks them for the recovery key is told.
   */
  need(): void;
}

/** One domain's words: a source sentence in, the person's words out. */
export type Say = (key: string, params?: Readonly<Record<string, unknown>>) => string;

/** An installed app listed in the bar's app switcher popover. */
export interface SwitchApp {
  readonly id: string;
  readonly name: string;
  readonly title: string;
  readonly icon: string;
  readonly color: string;
  readonly path: string;
  readonly for: readonly string[];
}

/** The domains whose sentences the city's parts say besides the shell's own (pol-shell), where they were said first. */
export interface CityWords {
  readonly os: Say;
  readonly kernel: Say;
  readonly passport: Say;
  readonly "pol-passport": Say;
  readonly kiln: Say;
}

/** What the factories city.bar, city.line and city.button are handed (client/index.ts): the mark, and the two moves. */
export interface CityMarkFace {
  readonly hooks: {
    readonly mark: Source<CityMark>;
    readonly switchApps: Source<readonly SwitchApp[]>;
    readonly sheet: Source<CitySheet>;
    readonly viewportWidth: Source<number>;
  };
  readonly words: CityWords;
  /** Opens the city's sheet. */
  readonly open: () => void;
  /** A press on 身份未注册: the person is asked for the recovery key (CityModel need). */
  readonly need: () => void;
  /** The bar's way back: one step back when the page was opened from another of the shell's pages, else the desktop. */
  readonly back: () => void;
  /** Prewarms an app's client chunk on hover or focus inside the switcher before the click lands. */
  readonly preload?: (appName: string) => void;
  /** Activates an app on pointer press inside the switcher before click navigation fires. */
  readonly activate?: (appName: string) => void;
  /** Opens the cross-platform keyboard command palette (`⌘K` / `Ctrl+K`). */
  readonly openCommand?: () => void;
  /** Platform-specific keyboard shortcut label (`⌘K` on Apple devices, `Ctrl+K` elsewhere). */
  readonly shortcut?: string;
}

/** The picture at the start of a page's bar: one of the city's pictures, or an installed app's own mark. */
export type BarPicture =
  | { readonly art: ArtName; readonly ground?: string }
  | { readonly app: { readonly icon: string; readonly color: string } | undefined };

/** What a page gives the factory city.bar. */
export interface CityBarProps {
  /** The app or root page's name (shown in the root switcher capsule and on the compact switcher icon). */
  readonly title: string;
  /** Optional semantic heading for a stepped sub-route (`.v2bar-title`), keeping `title` as the app's name on the switcher icon. */
  readonly subTitle?: string;
  readonly picture: BarPicture;
  /** False for a page that says its own name under the bar: the picture stands for the name, which is not said twice. */
  readonly named?: boolean;
  /**
   * True, a parent address ("/events"), or a callback on sub-route pages: morphs the split capsule's left chamber into
   * a step-back arrow while keeping the compact app switcher beside it (or draws PageBar alone when `flow` is true).
   */
  readonly goBack?: boolean | string | (() => void);
  /**
   * Viewport width (`px`) at and above which a two-column split-pane page displays its master list alongside the detail
   * pane, keeping the root `[⌂ Home | App ▾]` capsule instead of morphing to `[← Back]`.
   */
  readonly splitAt?: number;
  /** Explicit accessible label for the step-back button when `goBack` is a custom callback. */
  readonly backLabel?: string;
  /**
   * True for focused step-by-step onboarding, sign-in, recovery, and upgrade flows: draws PageBar's step arrow without
   * the app switcher capsule so mid-step flows stay distraction-free.
   */
  readonly flow?: boolean;
  /**
   * What the page does most, drawn at the bar's right before the city's word (the parts library's PageBar `actions`):
   * the page's own nodes, in either form of the bar. None when the page gives none.
   */
  readonly actions?: ReactNode;
}

/** What a custom-header app gives the factory city.switcher. */
export interface CitySwitcherProps extends Omit<CityBarProps, "actions" | "flow"> {
  /** True in narrow side rails to show icon + chevron without title text. */
  readonly compact?: boolean;
}

/** What the sheet's registration hands it (client/index.ts). */
export interface CitySheetFace extends Omit<CityModel, "sources" | "open"> {
  readonly hooks: { readonly sheet: Source<CitySheet> };
  readonly words: CityWords;
}

/** What the sheet keeps while the page lives (its registration's store): the words typed in its field. */
export interface CitySheetUi {
  typed: string;
  joinNote?: string;
}

/** What the command palette's registration in `shell.overlay` hands it. */
export interface CommandPaletteFace {
  readonly hooks: {
    readonly commandOpen: Source<boolean>;
    readonly switchApps: Source<readonly SwitchApp[]>;
  };
  readonly words: CityWords;
  readonly close: () => void;
  readonly shortcut: string;
  readonly preload?: (appName: string) => void;
}

/** Ephemeral search and highlight state inside the command palette's per-registration store. */
export interface CommandPaletteUi {
  query: string;
  active: number;
}
