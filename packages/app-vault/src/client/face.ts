// Interface contract between `@pol/app-vault/client`'s `apply` adapter and its pure
// React components (`page.tsx`, `sheets.tsx`).

import type { MainProps, Source, SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";
import type {
  VaultEntryDetail,
  VaultExportOptions,
  VaultExportScope,
  VaultImportOptions,
  VaultImportPreview,
  VaultImportResult,
  VaultSnapshot,
} from "../model.ts";

export interface FolderSyncSnapshot {
  readonly supported: boolean;
  readonly status: "unsupported" | "idle" | "needs-permission" | "syncing" | "active" | "error";
  readonly didDir: string;
  readonly fileCount: number;
  readonly lastSyncedAt: number | undefined;
  readonly error: string | undefined;
}

export interface VaultTextDump {
  readonly name: string;
  readonly text: string;
}

export interface VaultFace {
  readonly hooks: {
    readonly vault: Source<VaultSnapshot>;
    readonly folder: Source<FolderSyncSnapshot>;
  };
  readonly readHostSpace: () => Promise<void>;
  readonly pinMissingFiles: () => Promise<{ readonly fetched: number; readonly stillMissing: number }>;
  readonly clearCityCache: (cityDid: string) => Promise<number>;
  readonly inspectEntry: (id: string) => Promise<VaultEntryDetail | undefined>;
  readonly previewFile: (file: File) => Promise<VaultImportPreview>;
  readonly exportCarFile: (options: VaultExportOptions) => Promise<{ readonly bytes: number; readonly name: string }>;
  readonly exportReadableFile: (scope: VaultExportScope) => Promise<VaultTextDump | undefined>;
  readonly importFile: (file: File, options?: VaultImportOptions) => Promise<VaultImportResult>;
  readonly connectFolder: () => Promise<void>;
  readonly reconnectFolder: () => Promise<void>;
  readonly syncFolderNow: () => Promise<void>;
  readonly disconnectFolder: () => Promise<void>;
  readonly copyText: (text: string) => Promise<boolean>;
}

export interface VaultUiState {
  nav: string;
  mobileIn: boolean;
}

export const vaultUiStore = () =>
  defineStore({
    init: (): VaultUiState => ({ nav: "all", mobileIn: false }),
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

export interface VaultStoreProps {
  readonly useStore: SourceHook<VaultUiState>;
  readonly actions: {
    readonly pickNav: (nav: string) => void;
    readonly backToIndex: () => void;
  };
}

export type VaultProps = MainProps<VaultFace, "pol-vault"> & VaultStoreProps;
