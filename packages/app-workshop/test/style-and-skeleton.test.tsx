// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import type { PanelInfo } from "@pol/ui-layout";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import { OpeningPage, type OpeningView } from "../src/client/opening.tsx";

const roots: Root[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
});

const WORKSHOP_CSS = readFileSync(resolve(import.meta.dirname, "../src/client/workshop.css"), "utf8");

test("workshop.css omits @layer, scopes selectors under .ws-* roots, and enforces 44px mobile tap targets", () => {
  expect(WORKSHOP_CSS).not.toMatch(/@layer\b/);

  const unscoped = WORKSHOP_CSS.split("\n")
    .map((line) => line.trim())
    .filter((line) => /^(?:\.(?:num|search|hero|avatar|confirm|group|item|pop|seg|maker|visiting|facts)\b|h1\.apptitle\b)/.test(line));
  expect(unscoped).toEqual([]);

  const mobileMatch = WORKSHOP_CSS.match(/@media\s*\(max-width:\s*959\.98px\)\s*\{([\s\S]*?)\n\}/g) ?? [];
  const mobileCss = mobileMatch.join("\n");
  expect(mobileCss).toMatch(/\.ws-row\s*>\s*\.btn\s*\{[^}]*min-height:\s*44px/);
  expect(mobileCss).toMatch(/\.ws-pop\s+\.o[^{]*\{[^}]*min-height:\s*44px/);
});

test("OpeningPage renders SectionSkeleton instead of PageSkeleton while opening", async () => {
  const state = cell<OpeningView>({ status: "opening" });
  const panelInfo = cell<PanelInfo>({
    activePanelId: "workshop.opening",
    app: null,
    rest: "",
    missing: { kind: "app", name: "events", title: "Events" },
    path: "/events",
    search: "",
    hash: "",
    from: undefined,
    move: 1,
    moved: false,
    y: 0,
  });
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  await act(async () =>
    root.render(
      <OpeningPage
        {...standardKit()}
        sub=""
        useState={hookOf(state)}
        usePanelInfo={hookOf(panelInfo)}
        say={domain}
        t={domain("pol-workshop")}
        back={() => {}}
        install={async () => {}}
      />,
    ),
  );

  expect(box.querySelector(".ui-sec-skel")).not.toBeNull();
  expect(box.querySelector(".ui-skel-page")).toBeNull();
});
