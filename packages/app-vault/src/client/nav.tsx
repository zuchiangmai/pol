import type { PodFolderSnapshot } from "@pol/contract/pod";
import type { MainProps, Source, SourceHook } from "@pol/ui";
import type { CSSProperties, ReactNode } from "react";
import {
  VAULT_HOME,
  type VaultEntryDetail,
  type VaultExportOptions,
  type VaultExportScope,
  type VaultImportOptions,
  type VaultImportPreview,
  type VaultImportResult,
  type VaultSnapshot,
} from "../model.ts";

export type FolderSyncSnapshot = PodFolderSnapshot;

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

interface VaultStoreProps {
  readonly useStore: SourceHook<VaultUiState>;
  readonly actions: {
    readonly pickNav: (nav: string) => void;
    readonly backToIndex: () => void;
  };
}

export type VaultProps = MainProps<VaultFace, "pol-vault"> & VaultStoreProps;

export interface VaultNavFace {
  readonly hooks: { readonly vault: Source<VaultSnapshot> };
}

interface VaultSectionOwner {
  readonly section: string;
  readonly place: string;
  readonly sub?: string;
  readonly home?: string;
}

type VaultNavProps = Omit<MainProps<VaultNavFace, "pol-vault">, "sub"> & VaultSectionOwner;

export function VaultSettingsNav({ useVault, t, place }: VaultNavProps): ReactNode {
  const settled = useVault((s) => s.settled);
  const count = useVault((s) => s.entries.length);
  if (place !== "nav") return null;
  return (
    <a className="hl-item" href={VAULT_HOME}>
      <i className="hl-ico" style={{ "--k": "#4A5899" } as CSSProperties}>
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="4" y="4" width="16" height="16" rx="3" />
          <circle cx="12" cy="12" r="3.2" />
          <path d="M12 8.8V7M12 17v-1.8M8.8 12H7M17 12h-1.8" />
        </svg>
      </i>
      <span className="grow">{t("Data Vault")}</span>
      <span className="hl-peek">{settled ? t("{n, plural, one {# item} other {# items}}", { n: count }) : ""}</span>
      <i className="hl-go">›</i>
    </a>
  );
}
