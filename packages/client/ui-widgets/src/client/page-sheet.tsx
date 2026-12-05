import { Button } from "@pol/ui-kit/button";
import { Icon } from "@pol/ui-kit/figures";
import { Sheet } from "@pol/ui-kit/sheet";
import { Switch } from "@pol/ui-kit/switch";
import type { ReactNode } from "react";
import type { PageRow } from "../home.ts";
import type { Say } from "./page.tsx";
import "./page-sheet.css";

interface PageSheetProps {
  readonly open: boolean;
  readonly close: () => void;
  readonly rows: readonly PageRow[];
  readonly title: (page: string) => string;
  readonly hide: (page: string, hidden: boolean) => void;
  readonly order: (ids: readonly string[]) => void;
  readonly closeLabel: string;
  readonly t: Say;
}

/**
 * 编辑页面: the home's pages in order, each with how many widgets it holds, a switch that shows or hides it and arrows
 * that move it, as an iPhone's page editor does. A page hidden keeps its place and its widgets; the last page shown
 * cannot be hidden, so that the home always has one. `hide` hides a page or shows it again; `order` puts the pages in
 * the order its ids name.
 */
export function PageSheet({ open, close, rows, title, hide, order, closeLabel, t }: PageSheetProps): ReactNode {
  const shown = rows.filter((row) => !row.hidden).length;
  const moved = (at: number, by: number): readonly string[] => {
    const ids = rows.map((row) => row.id);
    const [one] = ids.splice(at, 1);
    if (one !== undefined) ids.splice(at + by, 0, one);
    return ids;
  };
  return (
    <Sheet
      open={open}
      onOpenChange={(now) => {
        if (!now) close();
      }}
      title={t("Edit Pages")}
      description={t("A page turned off is not shown on the home; its widgets stay on it.")}
      closeLabel={closeLabel}
      className="page-sheet"
    >
      <ol className="page-rows">
        {rows.map((row, at) => {
          const name = title(row.id);
          return (
            <li key={row.id} className="page-row" data-hidden={row.hidden || undefined}>
              <span className="page-row-text">
                <span className="page-row-name">{name}</span>
                <span className="page-row-count">{t("{n} widgets", { n: row.widgets })}</span>
              </span>
              <Button
                variant="ghost"
                className="page-move"
                aria-label={t("Move “{page}” up", { page: name })}
                disabled={at === 0}
                onClick={() => order(moved(at, -1))}
              >
                <Icon name="i-up" />
              </Button>
              <Button
                variant="ghost"
                className="page-move"
                aria-label={t("Move “{page}” down", { page: name })}
                disabled={at === rows.length - 1}
                onClick={() => order(moved(at, 1))}
              >
                <Icon name="i-down" />
              </Button>
              <Switch
                checked={!row.hidden}
                disabled={!row.hidden && shown <= 1}
                aria-label={t("Show “{page}”", { page: name })}
                onCheckedChange={(on) => hide(row.id, !on)}
              />
            </li>
          );
        })}
      </ol>
    </Sheet>
  );
}
