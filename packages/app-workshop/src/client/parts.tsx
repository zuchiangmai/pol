// The words of `t`: pol-workshop.

import type { AppStatus } from "@pol/apps";
import { type Audience, forPerson, isPicture, type Listing } from "@pol/contract/market";
import { sentence } from "@pol/locale/said";
import type { MainProps, Source } from "@pol/ui";
import { Icon } from "@pol/ui-kit/figures";
import type { PanelInfo } from "@pol/ui-layout";
import type { ReactNode } from "react";
import type { Cities, Device, Market } from "../model.ts";
import { type Say, short, spaced } from "./words.tsx";

export interface WorkshopFace {
  readonly hooks: {
    readonly cities: Source<Cities>;
    readonly market: Source<Market>;
    readonly device: Source<Device>;
    readonly at: Source<PanelInfo>;
    readonly keys: Source<KeyPress>;
  };
  readonly say: Say;
  readonly move: (path: string) => void;
  readonly select: (path: string) => void;
  readonly visit: (city: string) => Promise<void>;
  readonly install: (id: string, filesOnly?: boolean) => Promise<void>;
  readonly uninstall: (id: string) => Promise<void>;
  readonly setEnabled: (id: string, on: boolean) => Promise<void>;
  readonly update: (id: string) => Promise<void>;
}

export interface KeyPress {
  readonly n: number;
  readonly key: "" | "search" | "up" | "down" | "enter";
}

export type WorkshopProps = MainProps<WorkshopFace, "pol-workshop">;
type T = WorkshopProps["t"];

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
  readonly visit: WorkshopFace["visit"];
  readonly install: WorkshopFace["install"];
  readonly uninstall: WorkshopFace["uninstall"];
  readonly setEnabled: WorkshopFace["setEnabled"];
  readonly update: WorkshopFace["update"];
}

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
      {sentence("pol-workshop", text)}
    </div>
  ) : null;
}

export const useLabel = (useCities: Parts["useCities"]): ((city: string) => string) => {
  const home = useCities((c) => c.home);
  const label = useCities((c) => c.label);
  return (city) => (city === home ? label : short(city));
};

export const useMayUse = (useMarket: Parts["useMarket"]): ((app: { readonly for?: readonly Audience[] }) => boolean) => {
  const standing = useMarket((m) => m.standing);
  return (app) => forPerson(app.for ?? [], standing);
};

export const useMissing = (useMarket: Parts["useMarket"], useDevice: Parts["useDevice"]): ((l: Listing) => string[]) => {
  const optional = useMarket((m) => m.optional);
  const active = useDevice((d) => d.services);
  return (l) => {
    const missing = l.services.filter((svc) => !active.has(svc));
    const can = optional.get(l.cid) ?? [];
    return missing.filter((svc) => !can.includes(svc));
  };
};

export const useClosed = (useCity: Parts["useCity"], city: string): boolean => useCity((c) => c.closed !== undefined && c.did === city);

export const useWorkshopOf = (useCities: Parts["useCities"], t: T): ((city: string) => string) => {
  const label = useLabel(useCities);
  return (city) => spaced(t("{city} Workshop", { city: label(city) }));
};

export const useByDefault = (useMarket: Parts["useMarket"], useCities: Parts["useCities"]): ((a: AppStatus) => boolean) => {
  const read = useMarket((m) => m.read);
  const defaults = useMarket((m) => m.defaults);
  const shown = useCities((c) => c.shown);
  return (a) => (read && a.city === shown ? defaults.has(a.id) : a.byDefault);
};

export const useDown = (useMarket: Parts["useMarket"], useCities: Parts["useCities"]): ((a: AppStatus) => boolean) => {
  const home = useCities((c) => c.home);
  const takenDown = useMarket((m) => m.takenDown);
  return (a) => a.city === home && takenDown.has(a.id);
};
