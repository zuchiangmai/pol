// @vitest-environment happy-dom
//
// 大使馆's page draws each screen as kept in screens/, under the made-up city
// in screens/data.ts given as sources: a change to how a screen looks shows
// here, and its kept HTML is changed with it, on purpose. The sheets are the
// parts library's Sheet (its frame, its title): of them, the words and the
// buttons are held to what is kept.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import * as data from "./screens/data.ts";
import { button, click, draw, type Shape, sheet, unmount } from "./screens/draw.tsx";
import { kept, textOf } from "./screens/html.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(async () => {
  await unmount();
  vi.useRealTimers();
  document.body.replaceChildren();
});

const open = async (shape: Shape = {}): Promise<HTMLElement> => (await draw(shape)).box;
const page = async (shape: Shape, then?: (box: HTMLElement) => Promise<void>): Promise<string> => {
  const box = await open(shape);
  if (then) await then(box);
  return kept(box);
};
const screenFile = (name: string): string => join(import.meta.dirname, "screens", `${name}.html`);
const keptHtml = (name: string): string => readFileSync(screenFile(name), "utf8");
const keep = (name: string, html: string): void => {
  if (process.env.SCREENS === "write") writeFileSync(screenFile(name), html);
};

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  today: () => page({}),
  "today-quiet": () => page({ city: data.quiet, keys: {} }),
  all: () => page({ sub: `${data.CITY}/all` }),
  gate: () => page({ sub: `${data.CITY}/gate` }),
  review: () => page({ sub: `${data.CITY}/review` }),
  "review-empty": () => page({ city: data.quiet, sub: `${data.CITY}/review` }),
  invites: () => page({ sub: `${data.CITY}/invites` }),
  people: () => page({ sub: `${data.CITY}/people` }),
  person: () => page({ sub: `${data.CITY}/people/${data.EVE}` }),
  "person-me": () => page({ sub: `${data.CITY}/people/${data.ADA}` }),
  grants: () => page({ sub: `${data.CITY}/grants` }),
  profile: () => page({ sub: `${data.CITY}/profile` }),
  "profile-untold": () => page({ city: data.untold, sub: `${data.CITY}/profile` }),
  "profile-unlisted": () => page({ city: data.unlisted, sub: `${data.CITY}/profile` }),
  "profile-closed": () => page({ city: data.closed, sub: `${data.CITY}/profile` }),
  "profile-tagline": () => page({ city: data.taglined, sub: `${data.CITY}/profile` }),
  "profile-logo": () => page({ city: data.logoed, sub: `${data.CITY}/profile` }),
  "profile-logo-webp": () => page({ city: data.webpLogoed, sub: `${data.CITY}/profile` }),
  apps: () => page({ sub: `${data.CITY}/apps` }),
  charter: () => page({ sub: `${data.CITY}/charter` }),
  council: () => page({ sub: `${data.CITY}/council` }),
  "council-quiet": () => page({ city: data.quiet, sub: `${data.CITY}/council` }),
  coords: () => page({ sub: `${data.CITY}/coords` }),
  foundations: () => page({ sub: `${data.CITY}/foundations` }),
  "foundations-none": () => page({ sub: `${data.CITY}/foundations`, keys: {} }),
  "foundations-fixed": () => page({ sub: `${data.CITY}/foundations`, switches: [] }),
  log: () => page({ sub: `${data.CITY}/log` }),
  inviter: () => page({ me: data.CAL }),
  "inviter-charter": () => page({ me: data.CAL, sub: `${data.CITY}/charter` }),
  resident: () => page({ me: data.EVE }),
  opening: () => page({ settled: false }),
};

for (const [name, drawn] of Object.entries(SCREENS)) {
  test(`大使馆's screen ${name} is as kept`, async () => {
    const html = await drawn();
    keep(name, html);
    expect(html).toBe(keptHtml(name));
  });
}

/** The text of a kept sheet: its words and buttons, in order. */
const keptText = (name: string): string => {
  const box = document.createElement("div");
  box.innerHTML = keptHtml(name);
  return textOf(box);
};
const coords = async (who: string): Promise<void> => {
  const box = await open({ sub: `${data.CITY}/coords` });
  const row = [...box.querySelectorAll(".em-rows li")].find((li) => li.textContent?.includes(data.NAMES[who] ?? ""));
  await click(row?.querySelector("button"));
};
const linkShown = (): Promise<void> =>
  vi.waitFor(() => expect(document.querySelector(".ui-sheet [data-copy]")).not.toBeNull(), { timeout: 3000 });

const SHEETS: Readonly<Record<string, () => Promise<void>>> = {
  "sheet-invite": async () => click((await open()).querySelector(".em-head .em-b.primary")),
  "sheet-invite-link": async () => {
    await click((await open()).querySelector(".em-head .em-b.primary"));
    await click((await sheet()).querySelector('[data-k="link"]'));
    await linkShown();
  },
  "sheet-seat": async () => {
    await click((await open()).querySelector(".em-head .em-b.primary"));
    await click((await sheet()).querySelector('[data-k="visa"]'));
  },
  "sheet-scan": async () => click((await open()).querySelector(".em-head .em-b.ghost")),
  "sheet-key": async () => click((await open({ sub: `${data.CITY}/foundations` })).querySelector('[data-key="soniox"] .em-b:not(.ghost)')),
  "sheet-app": async () => click((await open({ sub: `${data.CITY}/foundations` })).querySelector('[data-app="x"] .em-b')),
  "sheet-service-off": async () =>
    click((await open({ sub: `${data.CITY}/foundations` })).querySelector('[data-svc="ai"] [role="switch"]')),
  "sheet-open": async () => click(button(await open({ sub: `${data.CITY}/profile` }), ".em-rows button", "取消公开")),
  "sheet-list": async () => click(button(await open({ city: data.unlisted, sub: `${data.CITY}/profile` }), ".em-rows button", "公开")),
  "sheet-logo": async () => click((await open({ sub: `${data.CITY}/profile` })).querySelector(".em-logo")),
  "sheet-nominate-pick": async () => click(button(await open({ sub: `${data.CITY}/council` }), ".em-head button", "提名协调者")),
  "sheet-nominate": async () => {
    await click(button(await open({ sub: `${data.CITY}/council` }), ".em-head button", "提名协调者"));
    await click((await sheet()).querySelector(`[data-who="${data.EVE}"]`));
  },
  "sheet-approve": async () => click(button(await open({ sub: `${data.CITY}/council` }), ".em-mfoot button", "同意")),
  "sheet-object": async () => click(button(await open({ sub: `${data.CITY}/council` }), ".em-mfoot button", "提出异议")),
  "sheet-remove": () => coords(data.BEA),
  "sheet-resign": () => coords(data.ADA),
  "sheet-grant-pick": async () => click(button(await open({ sub: `${data.CITY}/grants` }), ".em-grant button", "任命邀请人")),
  "sheet-grant": async () => {
    await click(button(await open({ sub: `${data.CITY}/grants` }), ".em-grant button", "任命邀请人"));
    await click((await sheet()).querySelector(`[data-who="${data.EVE}"]`));
  },
  "sheet-decline": async () => click(button(await open({ sub: `${data.CITY}/review` }), ".em-rfoot button", "拒绝")),
  "sheet-rekey-from": async () => click(button(await open({ sub: `${data.CITY}/review` }), ".em-rfoot button", "更换身份")),
  "sheet-rekey": async () => {
    await click(button(await open({ sub: `${data.CITY}/review` }), ".em-rfoot button", "更换身份"));
    await click((await sheet()).querySelector(`[data-who="${data.EVE}"]`));
  },
  "sheet-rekey-for": async () => click(button(await open({ sub: `${data.CITY}/people/${data.EVE}` }), ".em-actions button", "更换身份")),
  "sheet-show-invite": async () => {
    const box = await open({ sub: `${data.CITY}/invites` });
    const row = [...box.querySelectorAll(".em-rows li")].find((li) => li.textContent?.includes(data.NAMES[data.ADA] ?? ""));
    await click(button(row ?? box, "button", "链接"));
    await linkShown();
  },
};

for (const [name, opening] of Object.entries(SHEETS)) {
  test(`大使馆's ${name} says the words and buttons kept`, async () => {
    await opening();
    expect(textOf(await sheet())).toBe(keptText(name));
  });
}
