import type { Source } from "@pol/contract/source";
import type { View } from "@pol/contract/view";
import type { Looks } from "@pol/ui-kit/app-look";
import type { PageLink } from "@pol/ui-layout";

export function deskLinks(links: readonly PageLink[]) {
  const tiles = links
    .filter((page) => page.desk === "tile")
    .map(({ key, title, path, picture }) => ({
      key,
      title,
      path,
      ...("app" in picture ? picture.app : { icon: `p-${picture.art}`, ...(picture.ground ? { ground: picture.ground } : {}) }),
    }));
  const target = links.find((link) => link.add);
  const add = target?.add && { ...target.add, path: target.path };
  return { tiles, add, pages: links };
}

export type DeskNavigation = ReturnType<typeof deskLinks>;

declare module "@deepseek-ai/dsh-client-ui-slots" {
  interface SlotMap {
    "desk.agent": { kind: "keyed"; scope: "root"; owner: { readonly sub: string; readonly home: true } };
  }
}

declare module "cordis" {
  interface Context {
    "model.desk": DeskModel;
  }
}

/** One part an app published by someone else draws into home.apps: the app's name, and its tree. */
export interface AppTree {
  /** Which part it is: the app's name, and how many parts that app drew before it (an app may draw more than one). */
  readonly key: string;
  readonly plugin: string;
  readonly view: View;
}

/**
 * What the desk hands a home theme another plugin draws at "/" (`ctx.provide("model.desk")`): how each installed app
 * looks on its tile, what apps published by others draw into home.apps, whether there is a 登录 to lead to, and what a
 * press on a tile, on the person's mark, on 登录 or on 注册 does. A theme reads these through `hooks` and its face as the
 * desk's own themes do, so every theme opens and warms an app the same way.
 */
export interface DeskModel {
  readonly hooks: {
    readonly navigation: Source<DeskNavigation>;
    /** How each installed app looks on its tile, by the app's ID. */
    readonly looks: Source<Looks>;
    /** What apps published by others draw into home.apps, while the home is shown to someone signed in. */
    readonly widgets: Source<readonly AppTree[]>;
    /** Whether ui-identity's row is up, whose 登录 the home's button leads to. */
    readonly canLogin: Source<boolean>;
  };
  /** Opens an installed app's page, at its address on this device. */
  readonly openApp: (id: string) => void;
  /** Pre-fetches an installed app's bundle and client chunk on pointer hover or focus. */
  readonly warmApp?: (id: string) => void;
  /** Starts mounting an installed app on pointer press before navigation fires. */
  readonly activateApp?: (id: string) => void;
  /** Opens the sheet about the person on this device (ui-identity's). */
  readonly openMe: () => void;
  /** With no identity on this device: 登录 (ui-identity's page). */
  readonly login: () => void;
  /** With no identity on this device: 注册 (ui-identity's /new). */
  readonly signup?: () => void;
  /** Told what a callback of an app's tree throws. */
  readonly report: (err: unknown) => void;
  /** Once a callback of an app's tree has finished: the trees are drawn again. */
  readonly after: () => void;
}
