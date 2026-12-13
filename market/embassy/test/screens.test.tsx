// @vitest-environment happy-dom

import { existsSync, readFileSync, writeFileSync } from "node:fs";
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

const SOCIAL_ON = data.SWITCHES.map((w) => (w.id === "social" ? { id: "social", on: true, by: data.ADA, at: data.NOW } : w));
const X_ORG = { platform: "x", id: "x-org-1", handle: "zuchiangmai", name: "ZuChiangMai Official", broken: false } as const;
const INS_ORG = { platform: "ins", id: "ins-org-1", handle: "zuchiangmai.city", name: "ZuChiangMai", broken: true } as const;
const X_LONG = { platform: "x", id: "x-long-1", handle: "zu_longevity", name: "Zu Longevity", broken: false } as const;
const FB_ORG = { platform: "fb", id: "fb-org-1", handle: "zuchiangmai.page", name: "ZuChiangMai Page", broken: false } as const;
const grantFor = (account: string, handle: string) =>
  ({
    key: `g-${account}`,
    cid: `cid-${account}`,
    by: data.ADA,
    at: data.NOW,
    pending: false,
    platform: account.startsWith("ins") ? "ins" : "x",
    account,
    handle,
    shared: true,
    members: [data.EVE],
    roles: ["curator"],
  }) as const;
const SOCIAL_SHAPE: Shape = {
  sub: `${data.CITY}/social`,
  services: [...data.SERVICES, "social"],
  switches: SOCIAL_ON,
  socialAccounts: [X_ORG, X_LONG, INS_ORG, FB_ORG],
  socialGrants: [grantFor("x-org-1", "zuchiangmai"), grantFor("ins-org-1", "zuchiangmai.city")],
  socialEntities: [
    {
      key: "e-city",
      name: "ZuChiangMai",
      since: data.NOW - 1000,
      accounts: [
        { platform: "x", account: "x-org-1" },
        { platform: "ins", account: "ins-org-1" },
      ],
      by: data.ADA,
      at: data.NOW,
      pending: false,
    },
    {
      key: "e-long",
      name: "Longevity",
      since: data.NOW,
      accounts: [{ platform: "x", account: "x-long-1" }],
      by: data.ADA,
      at: data.NOW,
      pending: true,
    },
  ],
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
  models: () => page({ sub: "models", config: data.modelConfig() }),
  foundations: () => page({ sub: `${data.CITY}/capabilities` }),
  social: () => page(SOCIAL_SHAPE),
  "social-empty": () => page({ ...SOCIAL_SHAPE, socialAccounts: [], socialGrants: [], socialEntities: [] }),
  channels: () => page({ ...SOCIAL_SHAPE, sub: `${data.CITY}/channels` }),
  "foundations-none": () => page({ sub: `${data.CITY}/providers`, keys: {} }),
  "foundations-fixed": () => page({ sub: `${data.CITY}/capabilities`, switches: [] }),
  log: () => page({ sub: `${data.CITY}/log` }),
  quota: () => page({ sub: `${data.CITY}/quota` }),
  "quota-people": () => page({ sub: `${data.CITY}/quota/people` }, (box) => click(box.querySelector(".em-qpeople button"))),
  "quota-none": () => page({ sub: `${data.CITY}/quota`, quota: { ...data.QUOTA, offered: false, meters: [], people: [] } }),
  "quota-trouble": () =>
    page({
      sub: `${data.CITY}/quota`,
      quota: { ...data.QUOTA, answered: false },
      over: {
        readQuota: async () => {
          throw new Error("You’re offline.");
        },
      },
    }),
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
  "sheet-scan": async () => click((await open()).querySelector(".em-head .em-b.ghost")),
  "sheet-model": async () =>
    click((await open({ sub: "models", config: data.modelConfig() })).querySelector('[data-model-slot="writing"]')),
  "sheet-key": async () => click((await open({ sub: `${data.CITY}/providers` })).querySelector('[data-config-provider="soniox"]')),
  "sheet-app": async () => click((await open({ sub: `${data.CITY}/providers` })).querySelector('[data-config-provider="x"]')),
  "sheet-service-off": async () =>
    click((await open({ sub: `${data.CITY}/capabilities` })).querySelector('[data-svc="ai"] [role="switch"]')),
  "sheet-social-connect": async () => click((await open(SOCIAL_SHAPE)).querySelector("[data-social-add]")),
  "sheet-social-account": async () => click((await open(SOCIAL_SHAPE)).querySelector('[data-social-account="ins:ins-org-1"]')),
  "sheet-social-grant": async () => {
    await click((await open(SOCIAL_SHAPE)).querySelector('[data-social-account="fb:fb-org-1"]'));
    await click((await sheet()).querySelector('[data-social-grant="fb:fb-org-1"]'));
  },
  "sheet-social-disconnect": async () => {
    await click((await open(SOCIAL_SHAPE)).querySelector('[data-social-account="x:x-org-1"]'));
    await click((await sheet()).querySelector('[data-social-out="x:x-org-1"]'));
  },
  "sheet-social-entity-new": async () => click((await open(SOCIAL_SHAPE)).querySelector("[data-entity-new]")),
  "sheet-social-entity-edit": async () => click((await open(SOCIAL_SHAPE)).querySelector('[data-entity-edit="e-city"]')),
  "sheet-account-grant": async () =>
    click((await open(SOCIAL_SHAPE)).querySelector('[data-entity-grant="e-long"] [data-social-grant="x:x-long-1"]')),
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
  "sheet-remove-resident": async () =>
    click(button(await open({ sub: `${data.CITY}/people/${data.EVE}` }), ".em-actions button", "移出本城")),
  "sheet-quota-limit": async () =>
    click((await open({ sub: `${data.CITY}/quota` })).querySelector('table [data-meter="ai.tokens"] button')),
  "sheet-quota-grant": async () => {
    const box = await open({ sub: `${data.CITY}/quota/people` });
    await click(box.querySelector(".em-qpeople button"));
    await click(box.querySelector(".em-qacts .em-b.primary"));
  },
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
    const shown = await sheet();
    if (process.env.SCREENS === "write" && !existsSync(screenFile(name))) writeFileSync(screenFile(name), kept(shown));
    expect(textOf(shown)).toBe(keptText(name));
  });
}
