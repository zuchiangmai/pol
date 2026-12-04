import { BulkBar } from "@pol/ui-kit/bulk-bar";
import { Button } from "@pol/ui-kit/button";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { T } from "./face.ts";
import { picked } from "./lib/pick.ts";

interface Selecting {
  readonly sel: ReadonlySet<string> | null;
  readonly start: () => void;
  readonly stop: () => void;
  readonly pick: (id: string, range: boolean) => void;
  readonly all: () => void;
}

/** The selection of a wall whose cells stand in `order`; `setPicking` tells the page whether a selection is on. */
export function useSelecting(order: readonly string[], wide: boolean, setPicking: (on: boolean) => void): Selecting {
  const [sel, setSel] = useState<ReadonlySet<string> | null>(null);
  const last = useRef<string | null>(null);
  const put = (next: ReadonlySet<string> | null): void => {
    if (next === null) last.current = null;
    setSel(next);
    setPicking(next !== null);
  };
  useEffect(() => () => setPicking(false), [setPicking]);
  return {
    sel,
    start: () => put(new Set()),
    stop: () => {
      if (sel !== null) put(null);
    },
    pick: (id, range) => {
      if (sel === null) return;
      put(picked(sel, order, last.current, id, range && wide));
      last.current = id;
    },
    all: () => {
      if (sel !== null) put(new Set([...sel, ...order]));
    },
  };
}

/** 「选择」, and 「全选」 in its place while selecting. */
export function SelectButton({ s, t }: { readonly s: Selecting; readonly t: T }): ReactNode {
  return s.sel ? (
    <button type="button" className="btn ar-sel-b" onClick={s.all}>
      {t("Select All")}
    </button>
  ) : (
    <button type="button" className="btn ar-sel-b" onClick={s.start}>
      {t("Select", { $ctx: "Button: pick items to make into a poster or minutes" })}
    </button>
  );
}

/** The bar at the bottom while selecting: 「添加到…」 when there is somewhere to add to, `children`, 「取消」. */
export function SelectBar({
  n,
  addTo,
  stop,
  children,
  t,
}: {
  readonly n: number;
  readonly addTo: (() => void) | null;
  readonly stop: () => void;
  readonly children?: ReactNode;
  readonly t: T;
}): ReactNode {
  return (
    <BulkBar label={t("{n} selected", { n })} onClear={stop} clearLabel={t("Cancel")}>
      {addTo ? (
        <Button variant="primary" disabled={!n} onClick={addTo}>
          {t("Add To…", { $ctx: "Button: add this item to other events or collections" })}
        </Button>
      ) : null}
      {children}
    </BulkBar>
  );
}
