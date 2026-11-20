// @vitest-environment happy-dom
//
// 大使馆's screens and sheets as V0.2's view draws them, under the made-up
// city in market/embassy/test/screens/data.ts: the HTML of each is kept in
// that folder in the form html.ts says (SCREENS=write writes it), so that the
// view rewritten after DeepSeek Harness can be held to the same HTML. A sheet
// is kept as it stands once its opener has filled it.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type EmbassyApi, type EmbassyCity, FOREVER } from "@pol/app-kit/views/embassy";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import * as data from "../../../../market/embassy/test/screens/data.ts";
import { kept } from "../../../../market/embassy/test/screens/html.ts";
import type { SheetMount } from "../../src/os.ts";
import { standInOs } from "../../src/testing.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { views } = await import("../../src/views/embassy/index.ts");

/** The made-up city in the shape V0.2's view read one: with what pol has none of. */
const legacy = (c: ReturnType<typeof data.city>): EmbassyCity => ({
  ...c,
  founder: "",
  founderOn: false,
  home: "",
  slug: "",
  applyNote: "",
  joins: [],
  pending: c.pending.map((j) => ({ ...j, body: {} })),
  admits: c.admits.map((a) => ({ ...a, body: {} })),
  invites: c.invites.map((i) => ({ ...i, n: 1, until: FOREVER, name: undefined, claimed: undefined })),
  programs: new Map<string, never>(),
  reviews: [],
  rekeys: [],
  rekeyed: new Set(),
  allies: new Map<string, never>(),
  names: new Map<string, never>(),
});

const DIR = join(import.meta.dirname, "../../../../market/embassy/test/screens");

let mounted: Root | undefined;
afterEach(async () => {
  await act(async () => mounted?.unmount());
  mounted = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 10)));
};

interface Shape {
  readonly me?: string;
  readonly sub?: string;
  readonly city?: () => ReturnType<typeof data.city>;
  readonly settled?: boolean;
  readonly keys?: EmbassyApi["keys"];
  readonly offline?: boolean;
}

/** V0.2's view of 大使馆 over the made-up city, as `me`, at `sub`. */
async function open({ me = data.ADA, sub = "", city = data.city, settled = true, keys = () => data.KEYS, offline = false }: Shape = {}) {
  vi.useFakeTimers({ toFake: ["Date"], now: data.NOW });
  if (offline) vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const c = legacy(city());
  const coordinator = c.coords.has(me);
  const no = async (): Promise<never> => {
    throw new Error("pol has no such thing yet");
  };
  const done = async (): Promise<void> => {};
  const api: EmbassyApi = {
    me,
    settled: () => settled,
    mine: () => (settled && (coordinator || (c.inviters.has(me) && c.members.has(me))) ? [c] : []),
    city: () => (settled ? c : null),
    resident: () => c.members.has(me),
    standing: () => ({
      resident: c.members.has(me),
      coordinator,
      curator: c.curators.has(me),
      inviter: c.inviters.has(me),
      invites: coordinator || c.inviters.has(me),
    }),
    log: () => data.LOG,
    admitOf: (cc, who) => cc.admits.find((a) => a.links[2] === who),
    onChange: () => () => {},
    load: () => {},
    invite: async () => ({ key: "inv-5", code: `inv-5.${"cd".repeat(32)}` }),
    codeOf: async (inv) => (inv.id === "inv-2" ? data.CODE : undefined),
    revoke: done,
    admit: done,
    appoint: done,
    vote: done,
    resign: done,
    leave: done,
    decline: no,
    seat: no,
    inviteMany: no,
    veto: no,
    object: no,
    edit: done,
    logo: done,
    setApplyNote: no,
    rename: no,
    rekey: no,
    setOpen: done,
    setHome: no,
    setKey: done,
    probeKey: done,
    keys: coordinator ? keys : () => ({}),
    setAdmit: done,
    ally: no,
    found: no,
    saveProgram: no,
    cohort: no,
  };
  const os = standInOs({
    app: "embassy",
    title: () => "大使馆",
    name: (did, fallback) => fallback ?? data.nameOf(did),
    sheet(html: string, onMount?: SheetMount) {
      const wrap = document.createElement("div");
      wrap.className = "sheet-wrap";
      wrap.innerHTML = `<div class="sheet" role="dialog">${html}</div>`;
      document.body.append(wrap);
      let stop: unknown;
      const close = (): void => {
        wrap.remove();
        if (typeof stop === "function") stop();
      };
      wrap.addEventListener("click", (event) => {
        if (event.target instanceof Element && event.target.closest("[data-close]")) close();
      });
      stop = onMount?.(wrap.firstElementChild as HTMLElement, close);
      return close;
    },
  });
  const view = await views.embassy?.load();
  if (!view) throw new Error("no embassy view");
  const box = document.createElement("div");
  document.body.append(box);
  mounted = createRoot(box);
  await act(async () => mounted?.render(createElement(view as never, { os, api, sub, renderSlot: () => null })));
  await settle();
  return box;
}

const click = async (node: Element | null | undefined): Promise<void> => {
  if (!node) throw new Error("nothing to press");
  await act(async () => (node as HTMLElement).click());
  await settle();
};
const button = (box: ParentNode, selector: string, starts: string): Element | undefined =>
  [...box.querySelectorAll(selector)].find((b) => (b.textContent ?? "").startsWith(starts));
/** The sheet on top, once its opener has filled it. */
const sheet = async (): Promise<Element> => {
  await vi.waitFor(() => expect(document.querySelector(".sheet")).not.toBeNull(), { timeout: 3000 });
  await settle();
  const all = document.querySelectorAll(".sheet");
  return all[all.length - 1] as Element;
};
/** Waits for the sheet a pick opens after the picking one closed. */
const next = async (): Promise<Element> => {
  await new Promise<void>((resolve) => setTimeout(resolve, 260));
  return sheet();
};

const page = async (shape: Shape, then?: (box: HTMLElement) => Promise<void>): Promise<string> => {
  const box = await open(shape);
  if (then) await then(box);
  return kept(box);
};

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  today: () => page({}),
  "today-quiet": () => page({ city: data.quiet, keys: () => ({}) }),
  offline: () => page({ offline: true }),
  all: () => page({ sub: `${data.CITY}/all` }),
  gate: () => page({ sub: `${data.CITY}/gate` }),
  review: () => page({ sub: `${data.CITY}/review` }),
  "review-empty": () => page({ city: data.quiet, sub: `${data.CITY}/review` }),
  invites: () => page({ sub: `${data.CITY}/invites` }),
  "invites-open": () => page({ sub: `${data.CITY}/invites` }, (box) => click(box.querySelector(".em-fold"))),
  people: () => page({ sub: `${data.CITY}/people` }),
  person: () => page({ sub: `${data.CITY}/people/${data.EVE}` }),
  "person-me": () => page({ sub: `${data.CITY}/people/${data.ADA}` }),
  grants: () => page({ sub: `${data.CITY}/grants` }),
  profile: () => page({ sub: `${data.CITY}/profile` }),
  apps: () => page({ sub: `${data.CITY}/apps` }),
  charter: () => page({ sub: `${data.CITY}/charter` }),
  council: () => page({ sub: `${data.CITY}/council` }),
  "council-quiet": () => page({ city: data.quiet, sub: `${data.CITY}/council` }),
  coords: () => page({ sub: `${data.CITY}/coords` }),
  foundations: () => page({ sub: `${data.CITY}/foundations` }),
  "foundations-none": () => page({ sub: `${data.CITY}/foundations`, keys: () => ({}) }),
  log: () => page({ sub: `${data.CITY}/log` }),
  "log-open": () => page({ sub: `${data.CITY}/log` }, (box) => click(box.querySelector(".em-logrow"))),
  inviter: () => page({ me: data.CAL }),
  "inviter-old": () => page({ me: data.CAL }, (box) => click(box.querySelector(".em-fold"))),
  "inviter-charter": () => page({ me: data.CAL, sub: `${data.CITY}/charter` }),
  resident: () => page({ me: data.EVE }),
  opening: () => page({ settled: false }),

  "sheet-invite": async () => {
    const box = await open();
    await click(box.querySelector(".em-head .em-b.primary"));
    return kept(await sheet());
  },
  "sheet-invite-link": async () => {
    const box = await open();
    await click(box.querySelector(".em-head .em-b.primary"));
    await click((await sheet()).querySelector('[data-k="link"]'));
    await vi.waitFor(() => expect(document.querySelector(".sheet [data-copy]")).not.toBeNull(), { timeout: 3000 });
    return kept(await sheet());
  },
  "sheet-seat": async () => {
    const box = await open();
    await click(box.querySelector(".em-head .em-b.primary"));
    await click((await sheet()).querySelector('[data-k="visa"]'));
    return kept(await next());
  },
  "sheet-city": async () => {
    const box = await open();
    await click(box.querySelector(".em-rail .em-switch"));
    return kept(await sheet());
  },
  "sheet-scan": async () => {
    const box = await open();
    await click(box.querySelector(".em-head .em-b.ghost"));
    return kept(await sheet());
  },
  "sheet-key": async () => {
    const box = await open({ sub: `${data.CITY}/foundations` });
    await click(box.querySelector('[data-key="soniox"] .em-b:not(.ghost)'));
    return kept(await sheet());
  },
  "sheet-open": async () => {
    const box = await open({ sub: `${data.CITY}/profile` });
    await click(button(box, ".em-rows button", "取消公开"));
    return kept(await sheet());
  },
  "sheet-logo": async () => {
    const box = await open({ sub: `${data.CITY}/profile` });
    await click(box.querySelector(".em-logo"));
    return kept(await sheet());
  },
  "sheet-nominate-pick": async () => {
    const box = await open({ sub: `${data.CITY}/council` });
    await click(button(box, ".em-head button", "提名协调者"));
    return kept(await sheet());
  },
  "sheet-nominate": async () => {
    const box = await open({ sub: `${data.CITY}/council` });
    await click(button(box, ".em-head button", "提名协调者"));
    await click((await sheet()).querySelector(`[data-who="${data.EVE}"]`));
    return kept(await next());
  },
  "sheet-approve": async () => {
    const box = await open({ sub: `${data.CITY}/council` });
    await click(button(box, ".em-mfoot button", "同意"));
    return kept(await sheet());
  },
  "sheet-object": async () => {
    const box = await open({ sub: `${data.CITY}/council` });
    await click(button(box, ".em-mfoot button", "提出异议"));
    return kept(await sheet());
  },
  "sheet-remove": async () => {
    const box = await open({ sub: `${data.CITY}/coords` });
    const row = [...box.querySelectorAll(".em-rows li")].find((li) => li.textContent?.includes(data.NAMES[data.BEA] ?? ""));
    await click(row?.querySelector("button"));
    return kept(await sheet());
  },
  "sheet-resign": async () => {
    const box = await open({ sub: `${data.CITY}/coords` });
    const row = [...box.querySelectorAll(".em-rows li")].find((li) => li.textContent?.includes(data.NAMES[data.ADA] ?? ""));
    await click(row?.querySelector("button"));
    return kept(await sheet());
  },
  "sheet-grant-pick": async () => {
    const box = await open({ sub: `${data.CITY}/grants` });
    await click(button(box, ".em-grant button", "任命邀请人"));
    return kept(await sheet());
  },
  "sheet-grant": async () => {
    const box = await open({ sub: `${data.CITY}/grants` });
    await click(button(box, ".em-grant button", "任命邀请人"));
    await click((await sheet()).querySelector(`[data-who="${data.EVE}"]`));
    return kept(await next());
  },
  "sheet-decline": async () => {
    const box = await open({ sub: `${data.CITY}/review` });
    await click(button(box, ".em-rfoot button", "拒绝"));
    return kept(await sheet());
  },
  "sheet-rekey-from": async () => {
    const box = await open({ sub: `${data.CITY}/review` });
    await click(button(box, ".em-rfoot button", "更换身份"));
    return kept(await sheet());
  },
  "sheet-rekey": async () => {
    const box = await open({ sub: `${data.CITY}/review` });
    await click(button(box, ".em-rfoot button", "更换身份"));
    await click((await sheet()).querySelector(`[data-who="${data.EVE}"]`));
    return kept(await next());
  },
  "sheet-rekey-for": async () => {
    const box = await open({ sub: `${data.CITY}/people/${data.EVE}` });
    await click(button(box, ".em-actions button", "更换身份"));
    return kept(await sheet());
  },
  "sheet-show-invite": async () => {
    const box = await open({ sub: `${data.CITY}/invites` });
    const row = [...box.querySelectorAll(".em-rows li")].find((li) => li.textContent?.includes(data.NAMES[data.ADA] ?? ""));
    await click(button(row ?? box, "button", "链接"));
    await vi.waitFor(() => expect(document.querySelector(".sheet [data-copy]")).not.toBeNull(), { timeout: 3000 });
    return kept(await sheet());
  },
};

for (const [name, draw] of Object.entries(SCREENS)) {
  test(`大使馆's screen ${name}`, async () => {
    const html = await draw();
    const file = join(DIR, `${name}.html`);
    if (process.env.SCREENS === "write") writeFileSync(file, html);
    expect(html).toBe(readFileSync(file, "utf8"));
  });
}
