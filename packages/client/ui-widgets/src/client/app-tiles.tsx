import type { AppEntry, SourceHook } from "@pol/ui";
import type { Look, Looks } from "@pol/ui-kit/app-look";
import { AppLibrary, AddTile as PlusTile, AppTile as Tile } from "@pol/ui-kit/app-tile";
import { type Pager, usePager as usePages } from "@pol/ui-kit/pager";
import type { ReactNode } from "react";
import type { DeskFace, DeskProps } from "./page.tsx";
import type { TileGrip } from "./tile-drag.ts";

type T = DeskProps["t"];

interface AppTileProps {
  readonly app: AppEntry;
  readonly useLooks: SourceHook<Looks>;
  readonly useTile: DeskProps["useTile"];
  readonly openApp: DeskFace["openApp"];
  readonly warmApp?: DeskFace["warmApp"];
  readonly activateApp?: DeskFace["activateApp"];
  readonly still?: boolean | undefined;
  readonly grip?: TileGrip | undefined;
}

export function AppTile({ app, useLooks, useTile, openApp, warmApp, activateApp, still, grip }: AppTileProps): ReactNode {
  const look = useLooks((looks): Look | undefined => looks[app.id]);
  const said = useTile(app.name, (tile) => tile);
  if (look === undefined) return null;
  const tile = <Tile app={app} look={look} said={said} open={openApp} warm={warmApp} activate={activateApp} still={still} />;
  if (!grip) return tile;
  return (
    <div className="tile-place" data-app-id={app.id} {...grip}>
      {tile}
    </div>
  );
}

export function AddTile({ go, words, t, still }: Pick<DeskProps, "go" | "words"> & { readonly t: T; readonly still?: boolean }): ReactNode {
  return <PlusTile name={words.os("Add Apps")} title={t("Install apps from Workshop")} open={() => go("/workshop")} still={still} />;
}

type LibraryProps = Pick<DeskProps, "useLooks" | "useStore" | "actions" | "openApp" | "t"> & {
  readonly apps: readonly AppEntry[];
  readonly kind?: "page" | "shelf";
  readonly after?: ReactNode;
  readonly label?: string;
};

export function Library({ apps, useLooks, useStore, actions, openApp, t, kind, after, label }: LibraryProps): ReactNode {
  const query = useStore((state) => state.query);
  const looks = useLooks((all) => all);
  const words = { all: t("All Apps"), search: t("Search apps"), none: t("No apps yet"), unmatched: t("No apps match your search") };
  return (
    <AppLibrary
      apps={apps}
      looks={looks}
      query={query}
      ask={actions.setQuery}
      open={openApp}
      words={words}
      kind={kind}
      after={after}
      label={label}
    />
  );
}

export function usePager({ useStore, actions }: Pick<DeskProps, "useStore" | "actions">): Pager {
  return usePages(
    useStore((state) => state.page),
    actions.setPage,
  );
}
