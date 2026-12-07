import { cell, isSource, type Source } from "@pol/app-kit/source";
import type { AppsService } from "@pol/apps";
import type { DeskModel } from "@pol/ui-desk/model";
import type { Context } from "cordis";
import type { DeskWidget } from "../model.ts";
import { AboutCityCard, type AboutCityData, type AboutCityFace, AboutCityQuick, type AboutStanding } from "./about-city.tsx";

interface UiCityLike {
  readonly did?: string;
  readonly config?: { readonly label?: string; readonly about?: string };
  readonly city?: Source<{ readonly did: string; readonly name: string; readonly tagline?: string }>;
  readonly model?: {
    readonly sources?: {
      readonly sheet?: Source<{
        readonly here: { readonly did: string; readonly name: string; readonly about?: string };
        readonly standing?: string | undefined;
        readonly visiting?: boolean;
        readonly waiting?: boolean;
        readonly signedOut?: boolean;
      }>;
      readonly mark?: Source<{ readonly visit?: "visitor" | "waiting" | undefined }>;
    };
    open?(): void;
  };
}

function readCachedAbout(did: string): string {
  if (did === "") return "";
  try {
    const raw = globalThis.localStorage?.getItem("pol.city");
    if (!raw) return "";
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return "";
    const keptDid = "did" in parsed && typeof parsed.did === "string" ? parsed.did : "";
    const about = "about" in parsed && typeof parsed.about === "string" ? parsed.about.trim() : "";
    return keptDid === did ? about : "";
  } catch {
    return "";
  }
}

function countFromSource(src: unknown, field?: string): number | undefined {
  if (!isSource(src)) return undefined;
  try {
    const snap = src.getSnapshot();
    if (Array.isArray(snap)) return snap.length;
    if (field && typeof snap === "object" && snap !== null && field in snap) {
      const list = (snap as Record<string, unknown>)[field];
      if (Array.isArray(list)) return list.length;
    }
  } catch {}
  return undefined;
}

function readEventCounts(ctx: Context): { readonly eventCount?: number | undefined; readonly spaceCount?: number | undefined } {
  const eventsModel = ctx.get("model.events", false) as { readonly sources?: Readonly<Record<string, unknown>> } | undefined;
  const spacesModel = ctx.get("model.spaces", false) as { readonly sources?: Readonly<Record<string, unknown>> } | undefined;
  const evSources = eventsModel?.sources;
  const spSources = spacesModel?.sources;
  const eventCount =
    countFromSource(evSources?.events, "events") ??
    countFromSource(evSources?.upcoming, "events") ??
    countFromSource(evSources?.list, "items");
  const spaceCount =
    countFromSource(evSources?.spaces, "spaces") ??
    countFromSource(spSources?.spaces, "spaces") ??
    countFromSource(spSources?.rooms, "rooms");
  return { eventCount, spaceCount };
}

function toStanding(raw: string | undefined, markVisit: "visitor" | "waiting" | undefined): AboutStanding {
  if (raw === "coordinator" || raw === "curator" || raw === "resident") return raw;
  if (raw === "waiting" || markVisit === "waiting") return "waiting";
  return "visiting";
}

export function registerAboutCity(ctx: Context, tShell: (key: string, params?: Readonly<Record<string, unknown>>) => string): () => void {
  const desk = ctx["model.desk"] as DeskModel;
  const getUiCity = (): UiCityLike | undefined => ctx.get("uiCity", false) as UiCityLike | undefined;
  const readSnapshot = (): AboutCityData => {
    const uiCity = getUiCity();
    const sheet = uiCity?.model?.sources?.sheet?.getSnapshot();
    const mark = uiCity?.model?.sources?.mark?.getSnapshot();
    const citySnap = uiCity?.city?.getSnapshot();
    const did = sheet?.here.did ?? citySnap?.did ?? uiCity?.did ?? "";
    const rawName = sheet?.here.name || citySnap?.name || uiCity?.config?.label || "";
    const name = rawName === "本城" ? "" : rawName;
    const places = ctx.get("places", false) as { get?(id: string): { readonly about?: string } | undefined } | undefined;
    const about = (
      sheet?.here.about ??
      citySnap?.tagline ??
      (did !== "" ? places?.get?.(did)?.about : undefined) ??
      uiCity?.config?.about ??
      readCachedAbout(did)
    ).trim();
    const meDid = (ctx.get("keys", false) as { did?(): string | undefined } | undefined)?.did?.();
    const signedOut = sheet?.signedOut ?? meDid === undefined;
    const standing = signedOut ? "visiting" : toStanding(sheet?.standing, mark?.visit);
    const waiting = !signedOut && (Boolean(sheet?.waiting) || standing === "waiting");
    const visiting = !signedOut && (Boolean(sheet?.visiting) || standing === "visiting" || standing === "waiting");
    const apps = (ctx.get("apps", false) as AppsService | undefined)?.list() ?? [];
    const appCount = apps.filter((app) => app.enabled).length;
    const { eventCount, spaceCount } = readEventCounts(ctx);
    return {
      did,
      name,
      about,
      standing,
      visiting,
      waiting,
      signedOut,
      appCount,
      ...(eventCount !== undefined ? { eventCount } : {}),
      ...(spaceCount !== undefined ? { spaceCount } : {}),
    };
  };

  const about = cell<AboutCityData>(readSnapshot());
  const sync = (): void => {
    const next = readSnapshot();
    const prev = about.getSnapshot();
    if (
      prev.did === next.did &&
      prev.name === next.name &&
      prev.about === next.about &&
      prev.standing === next.standing &&
      prev.visiting === next.visiting &&
      prev.waiting === next.waiting &&
      prev.signedOut === next.signedOut &&
      prev.appCount === next.appCount &&
      prev.eventCount === next.eventCount &&
      prev.spaceCount === next.spaceCount
    ) {
      return;
    }
    about.set(next);
  };

  const widget: DeskWidget = {
    shape: "medium",
    shapes: ["large", "small"],
    page: "events",
    what: () => tShell("Walkable spaces, open sessions, and local-first community memory."),
  };

  const kernelSay = ctx.locale.bind("kernel") as (key: string) => string;
  const face: AboutCityFace = {
    hooks: { about },
    login: () => desk.login(),
    signup: () => (desk.signup ? desk.signup() : ctx.layout.go("/new")),
    openCity: () => getUiCity()?.model?.open?.(),
    kernelSay,
  };

  const cityName = (): string => {
    const now = readSnapshot().name;
    return now !== "" ? now : tShell("This city");
  };

  let offWidget: (() => void) | undefined;
  let offQuick: (() => void) | undefined;
  let offSheet: (() => void) | undefined;
  let offMark: (() => void) | undefined;
  let offCity: (() => void) | undefined;

  const wireSources = (): void => {
    offSheet?.();
    offMark?.();
    offCity?.();
    const uiCity = getUiCity();
    offSheet = uiCity?.model?.sources?.sheet?.subscribe(sync);
    offMark = uiCity?.model?.sources?.mark?.subscribe(sync);
    offCity = uiCity?.city?.subscribe(sync);
  };

  const updateRegistration = (): void => {
    const uiCity = getUiCity();
    const active = uiCity !== undefined && (uiCity.did ?? "") !== "";
    wireSources();
    sync();
    if (active && !offWidget) {
      offWidget = ctx.slots.inject("desk.widget", () =>
        ctx.slots.register(
          {
            name: "desk.widget",
            id: "city/about",
            label: () => tShell("About {city}", { city: cityName() }),
            order: 5,
            locale: "pol-shell",
            inject: () => ({ ...face, widget }),
          },
          AboutCityCard,
        ),
      );
      offQuick = ctx.slots.inject("desk.quick", () =>
        ctx.slots.register(
          {
            name: "desk.quick",
            id: "city/about",
            label: () => tShell("About {city}", { city: cityName() }),
            order: 5,
            locale: "pol-shell",
            inject: () => face,
          },
          AboutCityQuick,
        ),
      );
    } else if (!active && offWidget) {
      offWidget();
      offQuick?.();
      offWidget = undefined;
      offQuick = undefined;
    }
  };

  updateRegistration();
  const offApps = ctx.on("apps/changed", sync);
  const offCityChanged = ctx.on("city/changed" as keyof import("cordis").Events, sync);
  const offKeys = ctx.on("keys/loaded" as keyof import("cordis").Events, sync);
  const offNamed = ctx.on("ui-city/named" as keyof import("cordis").Events, sync);
  const offPlaces = ctx.on("places/changed" as keyof import("cordis").Events, sync);
  const offService = ctx.on("internal/service", (serviceName) => {
    if (
      serviceName === "uiCity" ||
      serviceName === "apps" ||
      serviceName === "places" ||
      serviceName === "keys" ||
      serviceName === "model.events" ||
      serviceName === "model.spaces"
    ) {
      updateRegistration();
    }
  });

  return () => {
    offApps();
    offCityChanged();
    offKeys();
    offNamed();
    offPlaces();
    offService();
    offSheet?.();
    offMark?.();
    offCity?.();
    offWidget?.();
    offQuick?.();
  };
}
