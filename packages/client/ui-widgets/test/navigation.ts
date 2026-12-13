import { domain } from "@pol/locale/words";
import type { DeskNavigation } from "@pol/ui-desk/model";
import type { Context } from "cordis";

export function navigation(): DeskNavigation {
  const add = { name: domain("os")("Add Apps"), title: domain("pol-shell")("Install apps from Workshop"), path: "/workshop" };
  return {
    add,
    tiles: [{ key: "page.passport", title: domain("passport")("Passport"), path: "/passport", icon: "p-passport" }],
    pages: [
      { key: "page.workshop", order: 10, path: "/workshop", title: domain("kiln")("Workshop"), add, picture: { art: "stoa" } },
      {
        key: "page.passport",
        order: 20,
        path: "/passport",
        title: domain("passport")("Passport"),
        desk: "tile",
        picture: { app: { icon: "p-passport", color: "blue" } },
        widget: { name: "passport", mark: { icon: "p-passport", color: "blue" } },
      },
      {
        key: "page.vault",
        order: 40,
        path: "/settings/vault",
        title: domain("pol-shell")("Data Vault"),
        picture: { art: "pithos" },
        widget: { name: "vault", mark: { icon: "p-pithos", color: "ink" }, signed: true },
      },
    ],
  };
}

export function mountPages(root: Context) {
  for (const { key, path, title, add, ...options } of navigation().pages) {
    root.layout.page({ key, exact: [path], title: () => title, navigation: { ...options, ...(add ? { add: () => add } : {}) } });
  }
}
