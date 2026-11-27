// What 设置's two sides share (packages/ui/README.md): the object layer
// (index.ts) counts what this device keeps and how it stands with the cities
// the page keeps, and provides this model as the service `model.hall`; the
// interface plugin (client/) draws it as 设置, V0.2's 市政厅, with the place
// hall.section where others bring their sections: 身份 (the shell's, which
// holds the keys) and 服务 (packages/app-services). Types only; neither side
// imports the other's code.
//
// The interface language is the page's own business (V0.2's i18n.js keeps the
// person's choice on this device), so it is not here: the interface plugin
// reads and picks it in its apply.

import type { Source } from "@pol/app-kit";

declare module "cordis" {
  interface Context {
    /** 设置's model, provided by the plugin itself (it is a row of pol's own tree, with its real ctx). */
    "model.hall": HallModel;
  }
}

/** What this device keeps, counted from the kernel's stores. */
export interface HallData {
  /** Every record held, replaced and removed ones included. */
  readonly records: number;
  /** Of them, signed by the person on this device. */
  readonly mine: number;
  /** Written here and not kept by the city's host yet. */
  readonly pending: number;
  /** Written here and refused by the city's host. */
  readonly refused: number;
}

/** The files records refer to that this device holds. */
export interface HallFiles {
  readonly kept: number;
  /** Of them, not given to the city's host yet. */
  readonly pending: number;
}

/** What reading again from the city's host did. */
export interface HallRecovered {
  /** Records held before, and after. */
  readonly before: number;
  readonly after: number;
}

/** The person's space on the city's host (garden, zumind 0140), in bytes. */
export interface HallSpace {
  readonly used: number;
  readonly quota: number;
}

/** A record the person signed, newest first: its type and when. */
export interface HallSigned {
  readonly type: string;
  readonly at: number;
  /** The name of the app on this device that signs this type; absent when none does. */
  readonly app?: string;
  /** That app's short name, the domain its title is said in in the person's language (@pol/ui/words appTitle); absent for a resident's app, whose title is as they wrote it. */
  readonly appName?: string;
}

/** How the person stands in a city. */
export type HallStanding = "coordinator" | "curator" | "resident" | "waiting" | "visitor";

/** A city the page keeps (ctx.places, zumind 0157), as 设置 › 城 lists it. */
export interface HallCity {
  readonly did: string;
  /** Its name, or the end of its DID while it says none. */
  readonly name: string;
  /** What it says it is. */
  readonly about?: string;
  /** Its site, from its DID document. */
  readonly host?: string;
  /** How the person stands there; undefined while not known. */
  readonly standing?: HallStanding;
  /** The page's own city: its host serves the page. It is not removed. */
  readonly own: boolean;
  /** The city the page shows now. */
  readonly shown: boolean;
  /** No dot for it. */
  readonly quiet: boolean;
  /** Records written to it that this device holds. */
  readonly records: number;
  /** Whether this city has no coordinator besides the person. */
  readonly lastCoordinator: boolean;
  /**
   * When the city was closed (zumind 0184); absent while it is open. A closed city's page has four rows only: how the
   * person stood there, what this device holds of it, exporting it, and removing it from this device.
   */
  readonly closed?: number;
  /** In a closed city: how many days the person lived there, to the day they left or it closed; absent when they never did. */
  readonly days?: number;
}

/** A newer version of an installed app waiting for the person to agree to extra permissions or services. */
export interface HallAppWaiting {
  readonly version: string;
  readonly grants: Readonly<Record<string, unknown>>;
  readonly services: readonly string[];
}

/** One installed app on this device (ctx.apps), as 设置 › 应用 manages it. */
export interface HallApp {
  readonly id: string;
  readonly name: string;
  readonly title: string;
  readonly version: string;
  readonly publisher: string;
  readonly city: string;
  readonly icon: string;
  readonly color: string;
  readonly byDefault: boolean;
  readonly enabled: boolean;
  readonly grants: Readonly<Record<string, unknown>>;
  readonly services: readonly string[];
  readonly error?: string;
  readonly waiting?: HallAppWaiting;
}

/** Where 设置's own sections are: /settings/hall/<section>/…, addresses 设置's interface plugin registers. */
export const HOME = "/settings/hall";

/** What an action that needs the city's host says when it cannot be reached, in source words: the interface plugin says it in the person's (pol-hall). */
export const OFFLINE = "无法连接到本城，请联网后再试。";

/** What exporting or removing a city's data says when the city is not closed (zumind 0184), in source words. */
export const NOT_CLOSED = "只有已关闭的城可以这样做。";

/** What they say on a page with no data pod. */
export const NO_POD = "这台设备上没有数据舱。";

/** Refusal when choosing a non-resident or closed city for Sync. */
export const NOT_RESIDENT_SYNC = "只能选择你是居民且仍在开放的城用于同步。";

/** Refusal when removing a closed city that still carries Sync while another open resident city exists. */
export const SWITCH_SYNC_FIRST = "请先更换同步所在的城，再从本机移除这座城。";

/** True when `c` is an open city where the person is a resident (`coordinator`, `curator`, or `resident`). */
export function isSyncCandidate(c: { readonly closed?: number; readonly standing?: HallStanding }): boolean {
  return c.closed === undefined && (c.standing === "coordinator" || c.standing === "curator" || c.standing === "resident");
}

/** How many of the person's newest signed records 数据 shows. */
export const SIGNED_SHOWN = 3;

/** What the device keeps and how it stands with its cities, as 设置 last counted it. A part that did not change keeps its reference. */
export interface Hall {
  /** False until the device's records have been counted once: before that, the counts are not known, not zero. */
  readonly settled: boolean;
  readonly data: HallData;
  /** The files records refer to that this device holds; undefined until they have been counted. */
  readonly files: HallFiles | undefined;
  /** The person's newest records signed on this device, newest first, at most SIGNED_SHOWN. */
  readonly signed: readonly HallSigned[];
  /** The person's space on the city's host; undefined until it is asked for (readSpace), and when it cannot be read (offline, no garden, no one here). */
  readonly space: HallSpace | undefined;
  /** The city's name, for saying who gives the space. */
  readonly city: string;
  /** The city's host, where records are read again from. */
  readonly host: string;
  /** Active Sync city DID (`""` when not in any city / unanchored; `undefined` when no pod runs on this page). */
  readonly syncCity?: string;
  /** The cities the page keeps, in the order of the city list; empty on a page that keeps none. */
  readonly cities: readonly HallCity[];
  /** Apps installed on this device (ctx.apps), for 设置 › 应用. */
  readonly apps: readonly HallApp[];
  /** Active city/device service names currently available on this device. */
  readonly services: readonly string[];
}

export interface HallModel {
  readonly sources: { readonly hall: Source<Hall> };
  /**
   * Reads again from the city's host: the person's own records, and every
   * set this device has read before, compared with the host's. What the host
   * has and this device lacks is fetched; what this device wrote and the host
   * lacks is sent. Nothing on this device is deleted. Fails with what to say
   * when the host cannot be reached.
   */
  recover(): Promise<HallRecovered>;
  /** Asks the city's host for the person's space (数据 asks as it is shown); it goes into the source. */
  readSpace(): Promise<void>;
  /** Turns a city's dot off (quiet) or on. */
  quiet(did: string, on: boolean): Promise<void>;
  /** Takes off the list a city the person only visited; false for one they live in, the page's own or the shown. */
  forgetCity(did: string): Promise<boolean>;
  /** Leaves a city the person lives in (the passport signs it); fails with what to say when it cannot. */
  leave(did: string): Promise<void>;
  /** Switches the personal Sync endpoint to an open resident city DID (or `""` when not in any city). */
  setSyncCity(did: string): Promise<void>;
  /** A closed city's data on this device as a .car (the records written to it, and their files), to be saved. */
  exportCity(did: string): Promise<readonly Uint8Array[]>;
  /**
   * Removes from this device what it holds of a closed city (every record written to it but the city's own card);
   * nothing is sent to any host, and other cities' records stay. Answers how many records went.
   */
  removeCity(did: string): Promise<number>;
  /** Turns an installed app on or off on this device. */
  setAppEnabled(id: string, on: boolean): Promise<void>;
  /** Agrees to a waiting update's extra permissions/services and upgrades the installed app. */
  updateApp(id: string): Promise<void>;
  /** Uninstalls an app from this device without deleting the person's records. */
  uninstallApp(id: string): Promise<void>;
}

/**
 * What 设置 gives each section it draws in hall.section: the section shown ("me" for 身份, "services" for 服务…),
 * where it is drawn ("nav", the side list; "pane", the section), the part of the address inside the section (in the
 * pane only), and where 设置 is. Its owners are V0.2's, so a section written either way fills it.
 */
export interface HallSectionOwner {
  readonly section: string;
  readonly place: "nav" | "pane";
  readonly sub?: string;
  readonly home: string;
}

/** The places 设置 leaves for others, and what each is given. */
export interface HallPlaces {
  /** A section of 设置: its row in the side list, and the section itself (身份 from the shell, 服务 from app-services). */
  readonly "hall.section": HallSectionOwner;
}

// dsh's slot table, merged with 设置's place: a list on the root's scope, given what HallPlaces says. The module is
// named by its path: dsh's packages are @pol/ui's dependency, and a plugin's own package does not resolve them
// (packages/ui/package.json).
declare module "../../ui/node_modules/@deepseek-ai/dsh-client-ui-slots/lib/types/index.js" {
  interface SlotMap {
    "hall.section": { kind: "list"; scope: "root"; owner: HallPlaces["hall.section"] };
  }
}
