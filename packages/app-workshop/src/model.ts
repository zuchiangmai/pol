// What the workshop's two sides share (packages/ui/README.md): the object
// layer (index.ts, workshop.ts) hands the page this model as the service
// model.workshop, and the interface plugin (client/) draws it. Types only,
// and the few constants both sides hold an app to; neither side imports the
// other's code.

import type { Source } from "@pol/app-kit";
import type { AppStatus, Shipped } from "@pol/apps";
import type { Listing } from "@pol/contract/market";

declare module "cordis" {
  interface Context {
    /** 工坊's model, provided by the workshop's row itself (index.ts): a core plugin, it runs with its real ctx. */
    "model.workshop": WorkshopModel;
  }
}

/** Who the apps that came with pol are by: no one published them to the city, the page itself serves their code. */
export const POL = "pol";

/** The first parts of the workshop's own addresses: an app that came with pol is not at one of these names. */
export const OWN: ReadonlySet<string> = new Set(["installed", "system", "app"]);

/** What the person is in the city shown: living there or not, and the offices held. */
export interface Standing {
  readonly resident: boolean;
  readonly roles: ReadonlySet<string>;
}

/**
 * The city shown and the cities the person can switch between. The same object until one of them changes.
 */
export interface Cities {
  /** The city this device lives in; "" when it belongs to none. */
  readonly home: string;
  /** The home city's name, as people say it. */
  readonly label: string;
  /** The city whose workshop is shown. */
  readonly shown: string;
  /** The cities the switcher offers, the home city first. */
  readonly known: readonly string[];
}

/**
 * The workshop of the city shown, as this device last read it from its own records. A part that did not change
 * keeps its reference.
 */
export interface Market {
  /** The city these listings are of; "" before any has been read. */
  readonly city: string;
  /** Whether the city's listings have been read once (or reading them failed). */
  readonly read: boolean;
  /** A reading is under way. */
  readonly loading: boolean;
  /** What went wrong last, reading or doing something here; undefined when nothing did. */
  readonly error: string | undefined;
  /** The catalogue of the apps that came with pol could not be fetched (no network): they are not among the listings. */
  readonly unreachable: boolean;
  /** The apps offered, newest first; in the home city those that came with pol among them. One app may have several versions. */
  readonly listings: readonly Listing[];
  /** The apps the city installs for everyone, by ID. */
  readonly defaults: ReadonlySet<string>;
  /** The apps shown as tiles on this city's home screen, by ID (app/desk overrides the listing's default `desk`). */
  readonly desk: ReadonlySet<string>;
  /** The apps the city has taken down, by ID. */
  readonly takenDown: ReadonlySet<string>;
  /** The listings of the apps taken down, those that came with pol among them in the home city. */
  readonly down: readonly Listing[];
  /** The city services an app can do without, by listing CID (read from its code). */
  readonly optional: ReadonlyMap<string, readonly string[]>;
  /** What the person is in the city: undefined before it has been read, or with no one signed in. */
  readonly standing: Standing | undefined;
  /** The person holds the coordinator's office in the city now. */
  readonly coordinator: boolean;
  /** The names on publishers' cards in the city, by DID; one with no card is not here. */
  readonly names: ReadonlyMap<string, string>;
}

/** What this device has: the apps installed, the parts that came with pol, and the city services it can use now. */
export interface Device {
  readonly apps: readonly AppStatus[];
  readonly shipped: readonly Shipped[];
  /** The city services provided now, by name. */
  readonly services: ReadonlySet<string>;
}

/** What happens when an uninstalled app's deep link is opened on demand. */
export type LinkOpen =
  /** Installed and mounted on this device: the layout switches to the app's own page. */
  | { readonly status: "installed" }
  /** A resident's listing that asks to sign records as the person: shown in place for a one-tap open. */
  | { readonly status: "confirm"; readonly listing: Listing }
  /** The city has not loaded a required host service the app needs. */
  | { readonly status: "blocked"; readonly listing: Listing; readonly missingServices: readonly string[] }
  /** The catalogue of shipped apps could not be reached offline. */
  | { readonly status: "unreachable" }
  /** No such app is in the workshop. */
  | { readonly status: "missing" };

export interface WorkshopModel {
  readonly sources: {
    readonly cities: Source<Cities>;
    readonly market: Source<Market>;
    readonly device: Source<Device>;
  };
  /**
   * The workshop's page was opened: the listings are read again when they were last read a while ago, the
   * catalogue of the apps that came with pol when it has not been had yet, and the installed apps follow them.
   */
  open(): Promise<void>;
  /** Opens an uninstalled app named by a deep link: installs silently when safe, or returns why it waits. */
  openForLink(target: { readonly id?: string; readonly name?: string }): Promise<LinkOpen>;
  /** Shows another city's workshop, or the home city's again; a city not known yet is added to the switcher. */
  visit(city: string): Promise<void>;
  /**
   * Installs an app at once, with all it asks for: the tap on 安装 is the person's agreement (0150). What went wrong,
   * the app not starting included, is the market's `error`.
   */
  install(id: string): Promise<void>;
  /** Takes an app off this device. */
  uninstall(id: string): Promise<void>;
  /** Turns an installed app on or off. */
  setEnabled(id: string, on: boolean): Promise<void>;
  /** Takes the newer version that waits for the person, with what it asks for: the person agreed, on the app's page. */
  update(id: string): Promise<void>;
  /** Installs the app for everyone in the city, or stops doing so (app/default); refused unless the person may. */
  setDefault(id: string, on: boolean): Promise<void>;
  /** Shows or hides the app's tile on this city's home screen (app/desk); refused unless the person may. */
  setDesk(id: string, on: boolean): Promise<void>;
  /** Takes the app down in the city, or puts it back (app/takedown); refused unless the person may. */
  setDown(id: string, on: boolean): Promise<void>;
}
