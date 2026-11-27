// What every part of the workshop's page is given (page.tsx, list.tsx,
// app-page.tsx, perm.tsx, system.tsx, rows.tsx), and the few small parts and
// hooks they share.
//
// The words of `t`: pol-workshop.

import type { AppStatus } from "@pol/apps";
import { type Audience, forPerson, isPicture, type Listing } from "@pol/contract/market";
import type { MainProps, Source } from "@pol/ui";
import { Icon } from "@pol/ui-kit/figures";
import type { PanelInfo } from "@pol/ui-layout";
import type { ReactNode } from "react";
import type { Cities, Device, Market, WorkshopModel } from "../model.ts";
import { type Say, short, spaced } from "./words.tsx";

/** What the workshop's registration hands its page (index.ts): the sources, the actions, and the ways to move. */
export interface WorkshopFace {
  readonly hooks: {
    readonly cities: Source<Cities>;
    readonly market: Source<Market>;
    readonly device: Source<Device>;
    /** Where the page is (ctx.layout's panelInfo). */
    readonly at: Source<PanelInfo>;
    /** The last key pressed for the list at the desktop's width (index.ts): `/`, ↑, ↓ or Enter, counted. */
    readonly keys: Source<KeyPress>;
  };
  /** The words of a domain: V0.2's sentences in V0.2's domains. */
  readonly say: Say;
  /** Moves to another page of the workshop, `path` as address.ts's inWorkshop gives it. */
  readonly move: (path: string) => void;
  /** Moves to another app's page in place of the one shown (↑ and ↓ in the list): no step in history for each. */
  readonly select: (path: string) => void;
  /** Back to one of `lists`: a step back in history when the page was opened from one, so it is as it was left; else to the first. */
  readonly back: (lists: readonly string[]) => void;
  readonly visit: WorkshopModel["visit"];
  readonly install: WorkshopModel["install"];
  readonly uninstall: WorkshopModel["uninstall"];
  readonly setEnabled: WorkshopModel["setEnabled"];
  readonly update: WorkshopModel["update"];
}

/** A key pressed for the list at the desktop's width; `n` counts the presses, so the same key twice is two. */
export interface KeyPress {
  readonly n: number;
  readonly key: "" | "search" | "up" | "down" | "enter";
}

export type WorkshopProps = MainProps<WorkshopFace, "pol-workshop">;
type T = WorkshopProps["t"];

/** What every part of the page is handed down. */
export interface Parts {
  readonly useCity: WorkshopProps["useCity"];
  readonly useCities: WorkshopProps["useCities"];
  readonly useMarket: WorkshopProps["useMarket"];
  readonly useDevice: WorkshopProps["useDevice"];
  readonly say: Say;
  readonly t: T;
  readonly go: WorkshopProps["go"];
  readonly move: WorkshopFace["move"];
  readonly select: WorkshopFace["select"];
  readonly back: WorkshopFace["back"];
  readonly visit: WorkshopFace["visit"];
  readonly install: WorkshopFace["install"];
  readonly uninstall: WorkshopFace["uninstall"];
  readonly setEnabled: WorkshopFace["setEnabled"];
  readonly update: WorkshopFace["update"];
}

/** A picture stands on its own ground (the page's art); an icon on the listing's color. */
export function AppIcon({
  app,
  size = "",
}: {
  readonly app: { readonly icon: string; readonly color: string };
  readonly size?: string;
}): ReactNode {
  return (
    <span className={`ic ${size} ${isPicture(app.icon) ? `pic ${app.icon}` : app.color}`.replace(/ +/g, " ").trim()}>
      <Icon name={app.icon} />
    </span>
  );
}

export function Err({ text }: { readonly text: string | undefined }): ReactNode {
  return text ? (
    <div className="err">
      <Icon name="i-alert" />
      {text}
    </div>
  ) : null;
}

/** The way back at the top of a page, as the design draws it. */
export function Crumb({ to, onClick }: { readonly to: string; readonly onClick: () => void }): ReactNode {
  return (
    <button type="button" className="crumb" onClick={onClick}>
      <Icon name="i-left" />
      {to}
    </button>
  );
}

/** A city's name: the home city's as people say it, another's DID cut short. */
export const useLabel = (useCities: Parts["useCities"]): ((city: string) => string) => {
  const home = useCities((c) => c.home);
  const label = useCities((c) => c.label);
  return (city) => (city === home ? label : short(city));
};

/**
 * Whether the workshop offers an app to the person: one whose listing names whom it is for (`for`: 大使馆, 策展,
 * 回声) only to them; the desktop draws its tile by the same rule. Before the city has been read, such an app is
 * offered to nobody.
 */
export const useMayUse = (useMarket: Parts["useMarket"]): ((app: { readonly for?: readonly Audience[] }) => boolean) => {
  const standing = useMarket((m) => m.standing);
  return (app) => forPerson(app.for ?? [], standing);
};

/** The city services an app cannot run without that the city has not loaded; one it can do without does not stop it. */
export const useMissing = (useMarket: Parts["useMarket"], useDevice: Parts["useDevice"]): ((l: Listing) => string[]) => {
  const optional = useMarket((m) => m.optional);
  const active = useDevice((d) => d.services);
  return (l) => {
    const missing = l.services.filter((svc) => !active.has(svc));
    const can = optional.get(l.cid) ?? [];
    return missing.filter((svc) => !can.includes(svc));
  };
};

/**
 * Whether `city` has closed (zumind 0184): it can be viewed and not changed. Known for this device's city alone (its
 * card here); another city's workshop that is visited is taken as open, and that city's host turns away what it refuses.
 */
export const useClosed = (useCity: Parts["useCity"], city: string): boolean => useCity((c) => c.closed !== undefined && c.did === city);

/** A city's workshop, as the 来源 fact and 已装 name it. */
export const useWorkshopOf = (useCities: Parts["useCities"], t: T): ((city: string) => string) => {
  const label = useLabel(useCities);
  return (city) => spaced(t("{city}工坊", { city: label(city) }));
};

/**
 * Whether the city installs an app for everyone now, as 已装 and an app's page say it: an app the city stopped
 * installing for everyone is the person's own from then on. One from a city whose workshop is not the one read here
 * keeps how it came.
 */
export const useByDefault = (useMarket: Parts["useMarket"], useCities: Parts["useCities"]): ((a: AppStatus) => boolean) => {
  const read = useMarket((m) => m.read);
  const defaults = useMarket((m) => m.defaults);
  const shown = useCities((c) => c.shown);
  return (a) => (read && a.city === shown ? defaults.has(a.id) : a.byDefault);
};

/** Whether the city has taken an installed app down: one from the home city's workshop only. */
export const useDown = (useMarket: Parts["useMarket"], useCities: Parts["useCities"]): ((a: AppStatus) => boolean) => {
  const home = useCities((c) => c.home);
  const takenDown = useMarket((m) => m.takenDown);
  return (a) => a.city === home && takenDown.has(a.id);
};
