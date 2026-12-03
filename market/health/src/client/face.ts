import type { MainProps, Source } from "@pol/ui";
import type { ReactNode } from "react";
import type { AppleState } from "./apple-state.ts";
import type { ChatRun } from "./chat-run.ts";
import type { DbStatus } from "./db/client.ts";
import type { TakeState } from "./db/handoff.ts";
import type { Deps } from "./deps.ts";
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
    /** The assistant's turn that runs or has just ended (chat-run.ts): it goes on while the person is on another page. */
    readonly chat: Source<ChatRun | null>;
  };
  /** Makes the wiring again, after it failed. */
  rewire(): void;
  /** Asks another tab to let the database go. */
  take(): void;
  /** True when mounted in the standalone `/health` profile without the city shell app roster. */
  readonly standalone?: boolean;
}

export type HealthProps = MainProps<HealthFace, "health">;

/** The hooks the page's parts read, as the page was given them (page.tsx puts them in a context). */
export type Live = Pick<HealthProps, "useDb" | "useInbox" | "useScan" | "useTake" | "useApple" | "useLan" | "useChat"> & {
  readonly switcher?: ReactNode;
};
