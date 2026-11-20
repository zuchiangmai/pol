// The design page of the workshop apps: every app under market/, its real
// code on the kit's test device with sample records, drawn by the kernel's
// renderer with the page's own styles. For looking at all the screens at
// once; it ships nowhere.

import { renderView, type WriteInput } from "@pol/device";
import { type AppModule, start } from "../../../packages/app-kit/src/testing.ts";
import { SPRITE } from "@pol/ui-theme/icons";
// The page's variables and the data trees' look, where they live (the page's own sheets are its packages').
import "@pol/ui-theme/tokens.css";
import "../../../packages/ui/src/tree/kit.css";

const apps = import.meta.glob<AppModule>("../../../market/*/src/index.ts", { eager: true });
const packages = import.meta.glob<{ version: string; pol: { name: string; title: string; summary: string } }>("../../../market/*/package.json", {
  eager: true,
  import: "default",
});

const CITY = "did:zu:city";
const [ADA, BEN, CHO, DEV] = ["did:zu:ada7k2", "did:zu:ben4m9", "did:zu:cho8q1", "did:zu:dev3x5"] as const;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const now = Date.now();
const zone = -new Date().getTimezoneOffset();
const event = (by: string, key: string): string => `${by}~${key}`;

/** Sample records of the kinds apps share, as their signers would have written them. */
const SEEDS: readonly (readonly [string, WriteInput])[] = [
  [ADA, { type: "ev/event", key: "reading", to: CITY, at: now - 9 * DAY, body: { title: "读书会：公地的治理", start: now + 2 * DAY, end: now + 2 * DAY + 2 * HOUR, place: "二楼书房", about: "读第三章。带上问题。", cap: 12 } }],
  [ADA, { type: "ev/event", key: "dinner", to: CITY, at: now - 12 * DAY, body: { title: "周日长桌晚餐", start: now - 3 * DAY, end: now - 3 * DAY + 3 * HOUR, place: "庭院", about: "每人带一道菜。" } }],
  [ADA, { type: "ev/event", key: "now", to: CITY, at: now - 2 * DAY, body: { title: "开放工作日", start: now - HOUR, end: now + 3 * HOUR, place: "一楼大厅", about: "带上手头的事，一起做。" } }],
  [BEN, { type: "ev/event", key: "run", to: CITY, at: now - DAY, body: { title: "晨跑", start: now + DAY, end: now + DAY + HOUR, place: "河边", about: "五公里，慢速。" } }],
  [BEN, { type: "ev/join", key: event(ADA, "reading"), to: CITY, at: now - 5 * DAY, body: {} }],
  [CHO, { type: "ev/join", key: event(ADA, "reading"), to: CITY, at: now - 4 * DAY, body: {} }],
  [BEN, { type: "ev/join", key: event(ADA, "dinner"), to: CITY, at: now - 6 * DAY, body: {} }],
  [CHO, { type: "ev/join", key: event(ADA, "dinner"), to: CITY, at: now - 6 * DAY, body: {} }],
  [DEV, { type: "ev/join", key: event(ADA, "dinner"), to: CITY, at: now - 5 * DAY, body: {} }],
  [BEN, { type: "ev/join", key: event(ADA, "now"), to: CITY, at: now - DAY, body: {} }],
  [ADA, { type: "ev/seen", key: `dinner~${BEN}`, to: CITY, at: now - 3 * DAY, body: { who: BEN } }],
  [ADA, { type: "ev/seen", key: `dinner~${CHO}`, to: CITY, at: now - 3 * DAY, body: { who: CHO } }],
  [BEN, { type: "arc/item", key: "photos", to: CITY, at: now - 2 * DAY, body: { kind: "link", title: "长桌晚餐的照片", url: "https://example.org/dinner", event: event(ADA, "dinner"), tags: ["照片"] } }],
  [CHO, { type: "arc/item", key: "recipe", to: CITY, at: now - 2 * DAY, body: { kind: "note", title: "那道南瓜汤的做法", text: "南瓜切块，烤到边缘发焦。\n\n加洋葱和高汤煮二十分钟，打碎。", event: event(ADA, "dinner"), tags: ["菜谱"] } }],
  [ADA, { type: "arc/item", key: "charter", to: CITY, at: now - 20 * DAY, body: { kind: "note", title: "本城公约", text: "安静时段：晚十一点到早七点。\n\n公共空间用完归位。" } }],
  [ADA, { type: "notice/post", key: "water", to: CITY, at: now - 5 * HOUR, body: { title: "周五上午停水", text: "九点到十二点检修管道。请提前储水。", pinned: true } }],
  [ADA, { type: "notice/post", key: "guest", to: CITY, at: now - 3 * DAY, body: { title: "访客登记", text: "带朋友来住，请提前一天在大使馆登记。" } }],
];

document.body.insertAdjacentHTML("afterbegin", SPRITE);
const main = document.getElementById("apps") as HTMLElement;
const nav = document.getElementById("nav") as HTMLElement;

for (const [file, app] of Object.entries(apps).sort(([a], [b]) => a.localeCompare(b))) {
  const folder = file.split("/").at(-3) ?? "";
  const pkg = packages[file.replace("src/index.ts", "package.json")];
  const device = start(app, { me: ADA, city: CITY, roles: ["coordinator", "curator"], residents: [ADA, BEN, CHO, DEV], now, zone });
  for (const [by, input] of SEEDS) device.seed(by, input);

  const frame = document.createElement("div");
  frame.className = "frame kit";
  const where = document.createElement("code");
  const draw = async (): Promise<void> => {
    try {
      const view = await device.open();
      frame.replaceChildren(renderView(view, document, (err) => console.warn(folder, err), () => void draw()));
    } catch (err) {
      frame.textContent = `${folder}: ${err instanceof Error ? err.message : String(err)}`;
    }
    where.textContent = `/${device.path()}`;
  };

  const figure = document.createElement("figure");
  figure.id = folder;
  const caption = document.createElement("figcaption");
  const title = document.createElement("b");
  title.textContent = pkg?.pol.title ?? folder;
  const meta = document.createElement("span");
  meta.textContent = `${pkg?.version ?? ""} · ${pkg?.pol.summary ?? ""}`;
  caption.append(title, meta, where);
  figure.append(caption, frame);
  main.append(figure);

  const link = document.createElement("a");
  link.href = `#${folder}`;
  link.textContent = pkg?.pol.title ?? folder;
  nav.append(link);
  void draw();
}
