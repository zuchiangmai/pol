import type { Standing } from "@pol/contract/market";
import { forSome, hasTile, type OnDesk, tileFor } from "@pol/ui-kit/app-look";

interface Tiled {
  readonly id: string;
  readonly enabled: boolean;
}

export function tiledIds(
  apps: readonly Tiled[],
  looks: Readonly<Record<string, OnDesk | undefined>>,
  here: Standing | undefined,
  ordered?: ReadonlySet<string>,
): string[] {
  const tiled = apps.filter((app) => {
    const look = looks[app.id];
    return app.enabled && look !== undefined && hasTile(look) && tileFor(look, here);
  });
  const later = (app: Tiled): boolean => !ordered?.has(app.id) && forSome(looks[app.id] ?? {});
  return [...tiled.filter((app) => !later(app)), ...tiled.filter(later)].map((app) => app.id);
}

export const PAGE_COLUMNS = 4;
export const PAGE_ROWS = 6;

type PlaceSize = "icon" | CardSize;
export type CardSize = "small" | "medium" | "large";

const SPANS: Readonly<Record<PlaceSize, readonly [columns: number, rows: number]>> = {
  icon: [1, 1],
  small: [2, 2],
  medium: [4, 2],
  large: [4, 4],
};

export const spansOf = (size: PlaceSize): readonly [columns: number, rows: number] => SPANS[size];

export function widgetKey(app: import("@pol/ui").AppEntry): string {
  return app.uiKey ?? (app.publisher === "pol" ? app.name : app.id);
}

export function pagesOf<T>(tiles: readonly T[], perPage: number, cells: (tile: T) => number = () => 1): readonly (readonly T[])[] {
  const room = Math.max(1, Math.floor(perPage));
  const pages: T[][] = [];
  let left = 0;
  for (const tile of tiles) {
    const need = Math.min(room, Math.max(1, cells(tile)));
    const last = pages.at(-1);
    if (last === undefined || need > left) {
      pages.push([tile]);
      left = room - need;
    } else {
      last.push(tile);
      left -= need;
    }
  }
  return pages;
}
