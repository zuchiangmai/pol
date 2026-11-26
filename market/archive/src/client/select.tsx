/* 选择 on a wall (the design draft's 「⑤ 选择与「添加到…」」, decided 2026-11-26): an event's or a topic's page and the
   space page's 素材 select materials the same way. 「选择」 starts it; while selecting the head shows 「全选」 in its place,
   which selects every cell 查看 shows. A click on a cell selects it or lets it go; on a wide screen a Shift-click selects
   the cells from the one clicked last to it, in the wall's order (lib/pick.ts). The bar at the bottom is the parts
   library's bulk bar: 「已选 n」, 「添加到…」, what the page adds between (制作海报, 生成纪要), 「送往发布台」 and 「取消」. */
import { BulkBar } from "@pol/ui-kit/bulk-bar";
import { Button } from "@pol/ui-kit/button";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { T } from "./face.ts";
import { picked } from "./lib/pick.ts";

/** A wall's selection: null while not selecting. */
export interface Selecting {
  readonly sel: ReadonlySet<string> | null;
  readonly start: () => void;
  readonly stop: () => void;
  /** A click on a cell; `range` when Shift was held. */
  readonly pick: (id: string, range: boolean) => void;
  /** Selects every cell the wall shows as well. */
  readonly all: () => void;
}

/** The selection of a wall whose cells stand in `order`; `setPicking` tells the page whether a selection is on. */
export function useSelecting(order: readonly string[], wide: boolean, setPicking: (on: boolean) => void): Selecting {
  const [sel, setSel] = useState<ReadonlySet<string> | null>(null);
  /* The cell clicked last: where a Shift-click's range starts */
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
      {t("全选")}
    </button>
  ) : (
    <button type="button" className="btn ar-sel-b" onClick={s.start}>
      {t("选择", { $ctx: "按钮：挑几件素材做成海报、纪要" })}
    </button>
  );
}

/** The bar at the bottom while selecting: 「添加到…」 when there is somewhere to add to, `children`, 「送往发布台」, 「取消」. */
export function SelectBar({
  n,
  addTo,
  publish,
  stop,
  children,
  t,
}: {
  readonly n: number;
  readonly addTo: (() => void) | null;
  readonly publish: () => void;
  readonly stop: () => void;
  readonly children?: ReactNode;
  readonly t: T;
}): ReactNode {
  return (
    <BulkBar label={t("已选 {n}", { n })} onClear={stop} clearLabel={t("取消")}>
      {addTo ? (
        <Button variant="primary" disabled={!n} onClick={addTo}>
          {t("添加到…", { $ctx: "按钮：把这件素材添加到别的活动或专题" })}
        </Button>
      ) : null}
      {children}
      <Button disabled={!n} onClick={publish}>
        {t("送往发布台")}
      </Button>
    </BulkBar>
  );
}
