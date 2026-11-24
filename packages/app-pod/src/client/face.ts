// Interface contract between `@pol/app-pod/client`'s `apply` adapter and its pure
// React components (`page.tsx`, `sheets.tsx`).

import type { MainProps, Source, SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";
import type {
  PodEntryDetail,
  PodExportOptions,
  PodExportScope,
  PodImportOptions,
  PodImportPreview,
  PodImportResult,
  PodSnapshot,
} from "../model.ts";

export interface FolderSyncSnapshot {
  readonly supported: boolean;
  readonly status: "unsupported" | "idle" | "needs-permission" | "syncing" | "active" | "error";
  readonly didDir: string;
  readonly fileCount: number;
  readonly lastSyncedAt: number | undefined;
  readonly error: string | undefined;
}

export interface PodTextDump {
  readonly name: string;
  readonly text: string;
}

export interface PodFace {
  readonly hooks: {
    readonly pod: Source<PodSnapshot>;
    readonly folder: Source<FolderSyncSnapshot>;
  };
  readonly readHostSpace: () => Promise<void>;
  readonly pinMissingFiles: () => Promise<{ readonly fetched: number; readonly stillMissing: number }>;
  readonly inspectEntry: (id: string) => Promise<PodEntryDetail | undefined>;
  readonly previewFile: (file: File) => Promise<PodImportPreview>;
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
  nav: string;
  mobileIn: boolean;
}

export const podUiStore = () =>
  defineStore({
    init: (): PodUiState => ({ nav: "all", mobileIn: false }),
    actions: {
      pickNav(state, nav: string) {
        state.nav = nav;
        state.mobileIn = true;
      },
      backToIndex(state) {
        state.mobileIn = false;
      },
    },
  });

export interface PodStoreProps {
  readonly useStore: SourceHook<PodUiState>;
  readonly actions: {
    readonly pickNav: (nav: string) => void;
    readonly backToIndex: () => void;
  };
}

export type PodProps = MainProps<PodFace, "pol-pod"> & PodStoreProps;
