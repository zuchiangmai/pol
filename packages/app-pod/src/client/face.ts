// Interface contract between `@pol/app-pod/client`'s `apply` adapter and its pure
// React components (`page.tsx`, `sheets.tsx`).

import type { MainProps, Source, SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";
import type { PodCheckResult, PodExportOptions, PodExportScope, PodImportOptions, PodImportResult, PodSnapshot } from "../model.ts";

export type PodTab = "overview" | "domains" | "media" | "cities";

export interface FolderSyncSnapshot {
  readonly supported: boolean;
  readonly status: "unsupported" | "idle" | "needs-permission" | "syncing" | "active" | "error";
  readonly folderName: string;
  readonly fileCount: number;
  readonly lastSyncedAt: number | undefined;
  readonly error: string | undefined;
}

export interface PersistedSnapshot {
  readonly can: boolean;
  readonly persisted: boolean | undefined;
}

export interface PodTextDump {
  readonly name: string;
  readonly text: string;
}

export interface PodFace {
  readonly hooks: {
    readonly pod: Source<PodSnapshot>;
    readonly folder: Source<FolderSyncSnapshot>;
    readonly persisted: Source<PersistedSnapshot>;
  };
  readonly readHostSpace: () => Promise<void>;
  readonly recoverFromHost: () => Promise<{ readonly before: number; readonly after: number }>;
  readonly pinMissingFiles: () => Promise<{ readonly fetched: number; readonly stillMissing: number }>;
  readonly syncPortableToCity: () => Promise<{ readonly queuedRecords: number; readonly queuedFiles: number }>;
  readonly clearLocalType: (space: string, type: string) => Promise<number>;
  readonly inspectRecord: (id: string) => Promise<unknown>;
  readonly verifyAll: () => Promise<PodCheckResult>;
  readonly requestPersist: () => Promise<boolean>;
  readonly exportCarFile: (options: PodExportOptions) => Promise<{ readonly bytes: number; readonly name: string }>;
  readonly exportReadableFile: (scope: PodExportScope) => Promise<PodTextDump | undefined>;
  readonly importFile: (file: File, options?: PodImportOptions) => Promise<PodImportResult>;
  readonly connectFolder: () => Promise<void>;
  readonly reconnectFolder: () => Promise<void>;
  readonly syncFolderNow: () => Promise<void>;
  readonly disconnectFolder: () => Promise<void>;
  readonly copyText: (text: string) => Promise<boolean>;
}

export interface PodUiState {
  tab: PodTab;
  reachFilter: "" | "device" | "self" | "public" | "orphan";
}

export const podUiStore = () =>
  defineStore({
    init: (): PodUiState => ({ tab: "overview", reachFilter: "" }),
    actions: {
      setTab(state, tab: PodTab) {
        state.tab = tab;
      },
      setReachFilter(state, filter: PodUiState["reachFilter"]) {
        state.reachFilter = filter;
      },
    },
  });

export interface PodStoreProps {
  readonly useStore: SourceHook<PodUiState>;
  readonly actions: {
    readonly setTab: (tab: PodTab) => void;
    readonly setReachFilter: (filter: PodUiState["reachFilter"]) => void;
  };
}

export type PodProps = MainProps<PodFace, "pol-pod"> & PodStoreProps;
