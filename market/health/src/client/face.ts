import type { MainProps, Source } from "@pol/ui";
import type { ReactNode } from "react";
import type { ChatRun } from "./chat/chat-run.ts";
import type { DbStatus } from "./db/client.ts";
import type { TakeState } from "./db/handoff.ts";
import type { Deps } from "./deps.ts";
import type { InboxState } from "./lib/health/inbox.ts";
import type { Live as LanLive } from "./lib/health/sync/lan.ts";
import type { CanteenView } from "./meals/canteen.ts";
import type { ScanAsk } from "./scan-sheet.tsx";
import type { AppleState } from "./sources/apple-state.ts";

export type OpenFailure = "files" | "page";

export type Wiring =
  | { readonly k: "idle" }
  | { readonly k: "opening" }
  | { readonly k: "failed"; readonly why: OpenFailure }
  | { readonly k: "ready"; readonly deps: Deps };

export interface HealthFace {
  readonly hooks: {
    readonly wiring: Source<Wiring>;
    readonly db: Source<DbStatus>;
    readonly inbox: Source<InboxState>;
    readonly scan: Source<ScanAsk | null>;
    readonly take: Source<TakeState>;
    readonly apple: Source<AppleState>;
    readonly lan: Source<LanLive>;
    readonly chat: Source<ChatRun | null>;
    readonly rooms: Source<number>;
    readonly canteen: Source<CanteenView>;
  };
  rewire(): void;
  take(): void;
  readonly standalone?: boolean;
}

export type HealthProps = MainProps<HealthFace, "health">;

export type Live = Pick<
  HealthProps,
  "useDb" | "useInbox" | "useScan" | "useTake" | "useApple" | "useLan" | "useChat" | "useRooms" | "useCanteen"
> & {
  readonly switcher?: ReactNode;
};
