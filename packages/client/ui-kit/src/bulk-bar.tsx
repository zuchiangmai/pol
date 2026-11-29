import type { ReactNode } from "react";
import { Button } from "./button.tsx";
import "@pol/ui-theme/tokens.css";
import "./bulk-bar.css";

export type BulkBarProps = {
  label: ReactNode;
  children?: ReactNode;
  extra?: ReactNode;
  onClear: () => void;
  clearLabel: string;
};

export function BulkBar({ label, children, extra, onClear, clearLabel }: BulkBarProps) {
  return (
    <div className="ui-bulk" role="toolbar" aria-label={typeof label === "string" ? label : undefined}>
      <span className="ui-bulk-label">{label}</span>
      {extra ? <span className="ui-bulk-extra">{extra}</span> : null}
      <span className="ui-bulk-acts">{children}</span>
      <Button variant="ghost" onClick={onClear}>
        {clearLabel}
      </Button>
    </div>
  );
}
