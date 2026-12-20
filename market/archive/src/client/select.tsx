import { BulkBar } from "@pol/ui-kit/bulk-bar";
import { Button } from "@pol/ui-kit/button";
import { ListChecks, SquareCheck } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { picked } from "./lib/pick.ts";
import type { ArchiveFace, T } from "./store.ts";

interface Selecting {
  readonly sel: ReadonlySet<string> | null;
  readonly start: () => void;
  readonly begin: (id: string) => void;
  readonly stop: () => void;
  readonly pick: (id: string, range: boolean) => void;
  readonly all: () => void;
}

const QUIET = ".ui-sheet, input, textarea, select, [contenteditable]";

export function useSelecting(
  order: readonly string[],
  wide: boolean,
  setPicking: (on: boolean) => void,
  keys: ArchiveFace["keys"],
): Selecting {
  const [sel, setSel] = useState<ReadonlySet<string> | null>(null);
  const last = useRef<string | null>(null);
  const put = (next: ReadonlySet<string> | null): void => {
    if (next === null) last.current = null;
    setSel(next);
    setPicking(next !== null);
  };
  useEffect(() => () => setPicking(false), [setPicking]);
  const on = sel !== null;
  useEffect(() => {
    if (!on) return undefined;
    return keys((e) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (e.target instanceof Element && e.target.closest(QUIET)) return;
      e.preventDefault();
      last.current = null;
      setSel(null);
      setPicking(false);
    });
  }, [on, keys, setPicking]);
  return {
    sel,
    start: () => put(new Set()),
    begin: (id) => {
      put(new Set([id]));
      last.current = id;
    },
    stop: () => {
      if (sel !== null) put(null);
    },
    pick: (id, range) => {
      if (sel === null) return;
      const next = picked(sel, order, last.current, id, range && wide);
      if (next.size === 0) {
        put(null);
        return;
      }
      put(next);
      last.current = id;
    },
    all: () => {
      if (sel !== null) put(new Set([...sel, ...order]));
    },
  };
}

export function SelectButton({ s, t }: { readonly s: Selecting; readonly t: T }): ReactNode {
  const label = s.sel ? t("Select All") : t("Select", { $ctx: "Button: pick items to make into a poster or minutes" });
  const Icon = s.sel ? SquareCheck : ListChecks;
  return (
    <button type="button" className="btn ar-sel-b" aria-label={label} title={label} onClick={s.sel ? s.all : s.start}>
      <Icon size={18} aria-hidden="true" />
      <span>{label}</span>
    </button>
  );
}

export function SelectBar({
  n,
  outside,
  reveal,
  addTo,
  stop,
  children,
  t,
}: {
  readonly n: number;
  readonly outside?: number;
  readonly reveal?: () => void;
  readonly addTo: (() => void) | null;
  readonly stop: () => void;
  readonly children?: ReactNode;
  readonly t: T;
}): ReactNode {
  return (
    <BulkBar
      extra={
        outside && reveal ? (
          <Button className="ar-reveal" variant="ghost" onClick={reveal}>
            {t("{n} outside this filter", { n: outside })} · {t("Show All")}
          </Button>
        ) : null
      }
      label={t("{n} selected", { n })}
      onClear={stop}
      clearLabel={t("Cancel")}
    >
      {addTo ? (
        <Button variant="primary" disabled={!n} onClick={addTo}>
          {t("Add To…", { $ctx: "Button: add this item to other events or collections" })}
        </Button>
      ) : null}
      {children}
    </BulkBar>
  );
}
