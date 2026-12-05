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
  app("curate", "策展", "p-pinakotheke", "violet", { for: ["coordinator", "curator"] }),
  app("bulletin", "布告栏", "p-heroes", "green"),
  app("todo", "待办", "a-check", "clay", { publisher: "did:zu:someone", byDefault: false }),
  app("clock", "水钟", "p-clepsydra", "teal", { error: "did not load" }),
  app("plaza", "广场", "p-orchestra", "blue", { enabled: false }),
  app("live", "现场", "p-theatre", "ink", { desk: false }),
];

/** What each app says on its tile, by its name. */
export const SIGNALS: ReadonlyMap<string, { readonly waiting: number; readonly label: string; readonly unread: boolean }> = new Map([
  ["events", { waiting: 3, label: "3 人待审批", unread: true }],
  ["archive", { waiting: 0, label: "", unread: true }],
  ["curate", { waiting: 2, label: "", unread: false }],
  ["bulletin", { waiting: 120, label: "", unread: false }],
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
