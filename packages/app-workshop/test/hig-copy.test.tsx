// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { applyLanguages, domain } from "@pol/locale/words";
import type { CityNow } from "@pol/ui";
import { hookOf, standardKit } from "@pol/ui/testing";
import type { PanelInfo } from "@pol/ui-layout";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import { CityApps } from "../src/client/city-apps.tsx";
import { OpeningPage, type OpeningView } from "../src/client/opening.tsx";
import { WorkshopPage } from "../src/client/page.tsx";
import type { KeyPress } from "../src/client/parts.tsx";
import type { Cities, Device, Market } from "../src/model.ts";
import * as data from "./screens/data.ts";

const roots: Root[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
  await applyLanguages(["en"]);
});

const CITIES: Cities = { home: data.CITY, label: data.LABEL, shown: data.CITY, known: [data.CITY] };
const HOME: CityNow = { did: data.CITY, name: data.LABEL, loaded: true, resident: true, roles: [] };
const EMPTY_MARKET: Market = {
  city: data.CITY,
  read: true,
  loading: false,
  error: undefined,
  listings: [],
  defaults: new Set(),
  desk: new Set(),
  takenDown: new Set(),
  down: [],
  optional: new Map(),
  standing: { resident: true, roles: new Set() },
  coordinator: false,
  names: new Map(),
};
const DEVICE: Device = { apps: [], shipped: data.SHIPPED, services: new Set() };

const at = (path: string): PanelInfo => ({
  activePanelId: "workshop",
  app: null,
  rest: path,
  missing: null,
  path: path === "" ? "/workshop" : `/workshop/${path}`,
  search: "",
  hash: "",
  from: undefined,
  move: 1,
  moved: false,
  y: 0,
});

async function renderWorkshop(path: string, market: Market = EMPTY_MARKET, device: Device = DEVICE) {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  await act(async () =>
    root.render(
      <WorkshopPage
        {...standardKit()}
        sub=""
        useCity={hookOf(HOME)}
        useAt={hookOf(at(path))}
        useCities={hookOf(CITIES)}
        useMarket={hookOf(market)}
        useDevice={hookOf(device)}
        say={domain}
        t={domain("pol-workshop")}
        move={() => {}}
        select={() => {}}
        useKeys={hookOf<KeyPress>({ n: 0, key: "" })}
        visit={async () => {}}
        install={async () => {}}
        uninstall={async () => {}}
        setEnabled={async () => {}}
        update={async () => {}}
      />,
    ),
  );
  return box;
}

test("system list and component detail pages never leak @pol/* packages, raw fiber IDs, record type codes, or lowercase pol", async () => {
  await applyLanguages(["en"]);

  const installedBox = await renderWorkshop("installed");
  const systemLink = installedBox.querySelector(".ws-system")?.textContent ?? "";
  expect(systemLink).toContain("Built-in system components");
  expect(systemLink).not.toMatch(/\bpol\b/);

  const systemBox = await renderWorkshop("system");
  const systemText = systemBox.querySelector(".ws-detail")?.textContent ?? "";
  expect(systemText).not.toContain("@pol/");
  expect(systemBox.querySelector(".ws-detail code")).toBeNull();
  expect(systemText).toContain("Odd");

  const partBox = await renderWorkshop("installed/app-workshop");
  const partText = partBox.querySelector(".ws-detail")?.textContent ?? "";
  expect(partText).not.toContain("@pol/");
  expect(partText).not.toContain("app-workshop");
  expect(partText).not.toContain("app/default");
  expect(partText).not.toMatch(/\bpol\b/);
  expect(partBox.querySelector(".ws-detail code")).toBeNull();
  expect(partText).toContain("Built-in");
  expect(partText).toContain("Slots");
  expect(partText).toContain("Records");
});

test("empty states end with a period, offer primary CTAs, and top-level Home action avoids Back to Home", async () => {
  await applyLanguages(["en"]);

  const browseBox = await renderWorkshop("");
  expect(browseBox.querySelector(".ui-empty-title")?.textContent).toBe("No apps in Workshop yet.");
  expect(browseBox.querySelector('.ui-empty-acts a.btn.accent[href="/push"]')).not.toBeNull();
  expect(browseBox.textContent).not.toContain("Back to Home");

  const installedBox = await renderWorkshop("installed");
  expect(installedBox.querySelector(".ui-empty-title")?.textContent).toBe("No installed apps yet.");
  expect(installedBox.querySelector('.ui-empty-acts a.btn.accent[href="/workshop"]')).not.toBeNull();

  const cityAppsBox = document.createElement("div");
  document.body.append(cityAppsBox);
  const cityAppsRoot = createRoot(cityAppsBox);
  roots.push(cityAppsRoot);
  await act(async () =>
    cityAppsRoot.render(
      <CityApps
        sub="apps"
        useCity={hookOf(HOME)}
        useMarket={hookOf(EMPTY_MARKET)}
        say={domain}
        setDefault={async () => {}}
        setDesk={async () => {}}
        setDown={async () => {}}
        t={domain("pol-embassy")}
      />,
    ),
  );
  expect(cityAppsBox.querySelector(".ui-empty-title")?.textContent).toBe("No apps in Workshop yet.");

  const openingBox = document.createElement("div");
  document.body.append(openingBox);
  const openingRoot = createRoot(openingBox);
  roots.push(openingRoot);
  await act(async () =>
    openingRoot.render(
      <OpeningPage
        {...standardKit()}
        sub=""
        useState={hookOf(cell<OpeningView>({ status: "missing" }))}
        usePanelInfo={hookOf(cell(at("")))}
        say={domain}
        t={domain("pol-workshop")}
        back={() => {}}
        install={async () => {}}
      />,
    ),
  );
  expect(openingBox.textContent).not.toContain("Back to Home");
  expect(openingBox.textContent).toContain("Home");
});
