// @vitest-environment happy-dom

import { cell } from "@pol/app-kit/source";
import { applyLanguages, domain } from "@pol/locale/words";
import type { Me } from "@pol/ui";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { AboutCityCard, type AboutCityData, AboutCityQuick } from "../src/client/about-city.tsx";
import { DeskPage, type Turn } from "../src/client/page.tsx";
import { WideDeskPage } from "../src/client/wide.tsx";
import { navigation } from "./navigation.ts";

vi.hoisted(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

beforeAll(async () => {
  await applyLanguages(["en"]);
});

const roots: Root[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) act(() => r.unmount());
  document.body.replaceChildren();
});

async function render(node: ReactNode): Promise<HTMLElement> {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  await act(async () => root.render(node));
  return box;
}

function aboutData(over: Partial<AboutCityData> = {}): AboutCityData {
  return {
    did: "did:zu:city",
    name: "ZuChiangMai",
    about: "Open sessions and local memory.",
    standing: "visiting",
    visiting: true,
    waiting: false,
    signedOut: false,
    appCount: 1,
    links: new Map([["events", "/events"]]),
    residentCount: 1,
    eventCount: 1,
    spaceCount: 1,
    ...over,
  };
}

test("AboutCityCard and AboutCityQuick render singular and plural English metrics", async () => {
  const t = domain("pol-shell");
  const mark = { icon: "p-city", ground: "app" } as const;
  const singularCard = await render(
    <AboutCityCard
      {...standardKit()}
      size="medium"
      mark={mark}
      name="About"
      useAbout={hookOf(aboutData())}
      useCanLogin={hookOf(true)}
      login={vi.fn()}
      signup={vi.fn()}
      openCity={vi.fn()}
      kernelSay={(k) => k}
      t={t}
    />,
  );
  expect(singularCard.querySelector(".ac-live-line")?.textContent).toBe("1 resident · 1 session · 1 space");

  const pluralCard = await render(
    <AboutCityCard
      {...standardKit()}
      size="medium"
      mark={mark}
      name="About"
      useAbout={hookOf(aboutData({ residentCount: 2, eventCount: 3, spaceCount: 4 }))}
      useCanLogin={hookOf(true)}
      login={vi.fn()}
      signup={vi.fn()}
      openCity={vi.fn()}
      kernelSay={(k) => k}
      t={t}
    />,
  );
  expect(pluralCard.querySelector(".ac-live-line")?.textContent).toBe("2 residents · 3 sessions · 4 spaces");

  const singularQuick = await render(
    <AboutCityQuick
      {...standardKit()}
      mark={mark}
      name="About"
      item="overview"
      close={vi.fn()}
      useAbout={hookOf(aboutData({ appCount: 1 }))}
      useCanLogin={hookOf(true)}
      login={vi.fn()}
      signup={vi.fn()}
      openCity={vi.fn()}
      kernelSay={(k) => k}
      t={t}
    />,
  );
  expect(singularQuick.querySelector(".ac-q-meta")?.textContent).toContain("1 resident");
  expect(singularQuick.querySelector(".ac-q-meta")?.textContent).toContain("1 app");
  expect(singularQuick.querySelector(".ac-q-meta")?.textContent).not.toContain("1 residents");
  expect(singularQuick.querySelector(".ac-q-meta")?.textContent).not.toContain("1 apps");
});

test("Cards theme uses ASCII colon in English page labels on phone and computer", async () => {
  const t = domain("pol-shell");
  const ui = cell({ page: 0, query: "", editing: false, adding: false });
  const baseProps = {
    ...standardKit({
      useMe: hookOf<Me>({ did: "did:zu:ada" }),
      useApps: hookOf([{ id: "id-events", name: "events", title: "Events", publisher: "pol", enabled: true }]),
    }),
    sub: "",
    useStore: hookOf(ui),
    actions: { setPage: vi.fn(), setQuery: vi.fn(), setEditing: vi.fn(), setAdding: vi.fn() },
    useLooks: hookOf({ "id-events": { icon: "p-theatre", color: "rose", error: undefined, for: [], desk: true } }),
    useWidgets: hookOf([]),
    useCanLogin: hookOf(false),
    useNavigation: hookOf(navigation()),
    useTurns: hookOf(cell<Turn>({ n: 0, by: 0 })),
    useOffers: hookOf([
      { id: "events/next", app: "events", name: "Next", order: 0, shape: "large" as const, what: () => "Events", page: "events" as const },
    ]),
    useQuicks: hookOf(new Set<string>()),
    useChoices: hookOf({}),
    useHome: hookOf(undefined),
    useAppOrder: hookOf([]),
    openApp: vi.fn(),
    warmApp: vi.fn(),
    activateApp: vi.fn(),
    openMe: vi.fn(),
    login: vi.fn(),
    report: vi.fn(),
    after: vi.fn(),
    arrangeHome: vi.fn(),
    arrangeApps: vi.fn(),
    renderSlot: () => null,
    renderFactorySlot: () => null,
    words: { os: domain("os") },
    t,
  };

  const phone = await render(<DeskPage {...baseProps} />);
  const phoneLabel = phone.querySelector(".pages > .page")?.getAttribute("aria-label") ?? "";
  expect(phoneLabel).toBe("Page 1: Events");
  expect(phoneLabel).not.toContain("：");

  const wide = await render(<WideDeskPage {...baseProps} />);
  const wideLabel = wide.querySelector(".shelves > .shelf")?.getAttribute("aria-label") ?? "";
  expect(wideLabel).toBe("Page 1: Events");
  expect(wideLabel).not.toContain("：");
});
