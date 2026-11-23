// One set of made-up data for the desktop's screens (screens.test.tsx): the
// city, the person, the apps installed here, what each app says on its tile,
// and two apps published by others that draw into home.apps.

import { v } from "@pol/contract/view";

export const CITY = "did:zu:city-zuzalu";
export const CITY_NAME = "测试城";
export const ME = "did:zu:ada-0000000001";

/** An app installed here, as the device's roster lists it (the fields the desktop reads). */
export interface DeskApp {
  readonly id: string;
  readonly name: string;
  readonly title: string;
  readonly publisher: string;
  readonly byDefault: boolean;
  readonly icon: string;
  readonly color: string;
  readonly enabled: boolean;
  readonly error: string | undefined;
  readonly for?: readonly ("resident" | "inviter" | "coordinator" | "curator")[];
  readonly desk?: boolean;
}

const app = (name: string, title: string, icon: string, color: string, more: Partial<DeskApp> = {}): DeskApp => ({
  id: `id-${name}`,
  name,
  title,
  publisher: "pol",
  byDefault: true,
  icon,
  color,
  enabled: true,
  error: undefined,
  ...more,
});

export const APPS: readonly DeskApp[] = [
  app("events", "活动", "p-theatre", "rose"),
  app("archive", "档案馆", "p-shelves", "clay"),
  // For the people who run the city: drawn once the city is read and the person holds the office.
  app("curate", "策展", "p-pinakotheke", "violet", { for: ["coordinator", "curator"] }),
  app("bulletin", "布告栏", "p-heroes", "green"),
  // A plain icon on one of the seven colours, published by someone else.
  app("todo", "待办", "a-check", "clay", { publisher: "did:zu:someone", byDefault: false }),
  // One that did not come up: 出错.
  app("clock", "水钟", "p-clepsydra", "teal", { error: "did not load" }),
  // Installed and turned off: no tile.
  app("plaza", "广场", "p-orchestra", "blue", { enabled: false }),
  // Its listing says it has no tile: opened from another app's page.
  app("live", "现场", "p-theatre", "ink", { desk: false }),
];

/** What each app says on its tile, by its name. */
export const SIGNALS: ReadonlyMap<string, { readonly waiting: number; readonly label: string; readonly unread: boolean }> = new Map([
  ["events", { waiting: 3, label: "3 人待审批", unread: true }],
  ["archive", { waiting: 0, label: "", unread: true }],
  ["curate", { waiting: 2, label: "", unread: false }],
  ["bulletin", { waiting: 120, label: "", unread: false }],
  // An app that did not come up says nothing on its tile, whatever it said.
  ["clock", { waiting: 5, label: "", unread: true }],
]);

/** Two apps published by others, each drawing a part into home.apps. */
export const WIDGETS = [
  {
    plugin: "duty",
    tree: v("section", { class: "card" }, v("h3", {}, "本周值班"), v("p", {}, "周三 · 阿达"), v("button", { onClick: () => {} }, "换班")),
  },
  { plugin: "weather", tree: v("p", {}, "晴 · 21°") },
] as const;

/** What stands for the card ui-identity puts under the desktop until the recovery key is saved. */
export const SAVE_CARD = '<aside class="save-remind"><b>保存恢复密钥</b></aside>';
