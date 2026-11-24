// What 健康's registration hands its page (index.ts): the sources the page draws from, as hooks, and what the page
// does on its side. Everything that touches the browser (the encrypted database and its worker, the health backend,
// the camera, files) is made in the plugin's apply (wire.ts), not in a component. Types only.

import type { MainProps, Source } from "@pol/ui";
import type { AppleState } from "./apple-state.ts";
import type { DbStatus } from "./db/client.ts";
import type { TakeState } from "./db/handoff.ts";
import type { Deps } from "./deps.ts";
import type { Env as BrowserEnv } from "./env.ts";
import type { InboxState } from "./lib/health/inbox.ts";
import type { Live as LanLive } from "./lib/health/sync/lan.ts";
import type { ScanAsk } from "./scan-sheet.tsx";

/** The page's wiring: made the first time the page is drawn, and again when the person on the device changes. */
export type Wiring =
  | { readonly k: "idle" }
  | { readonly k: "opening" }
  | { readonly k: "failed" }
  | { readonly k: "ready"; readonly deps: Deps };

export interface HealthFace {
  readonly hooks: {
    readonly wiring: Source<Wiring>;
    /** The database's state (db/client.ts). */
    readonly db: Source<DbStatus>;
    /** How collecting results stands (lib/health/inbox.ts). */
    readonly inbox: Source<InboxState>;
    /** The scan sheet that is open, if one is (scan-sheet.tsx). */
    readonly scan: Source<ScanAsk | null>;
    /** Asking another tab to let the database go (db/handoff.ts). */
    readonly take: Source<TakeState>;
    /** The Apple Health import: how it runs and how it ended (apple-state.ts). */
    readonly apple: Source<AppleState>;
    /** pol: LAN sync with this person's other devices: a row per device (lib/health/sync/lan.ts). */
    readonly lan: Source<LanLive>;
  };
  /** Where the page is opened: browser, standalone, or an in-app webview (env.ts). */
  readonly env: BrowserEnv;
  /** Current page URL for InAppGate's copy/open-in-browser flow. */
  href(): string;
  /** Navigates away to open in an external browser. */
  leave(url: string): void;
  /** Hard-reloads the page after repeated wiring failures. */
  reload(): void;
  /** Copies text to the clipboard. */
  copy(text: string): Promise<boolean>;
  /** Makes the wiring again, after it failed. */
  rewire(): void;
  /** Asks another tab to let the database go. */
  take(): void;
}

export type HealthProps = MainProps<HealthFace, "health">;
export type T = HealthProps["t"];

/** The hooks the page's parts read, as the page was given them (page.tsx puts them in a context). */
export type Live = Pick<HealthProps, "useDb" | "useInbox" | "useScan" | "useTake" | "useApple" | "useLan">;
