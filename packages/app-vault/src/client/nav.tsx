import type { MainProps, Source } from "@pol/ui";
import type { CSSProperties, ReactNode } from "react";
import { VAULT_HOME, type VaultSnapshot } from "../model.ts";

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
