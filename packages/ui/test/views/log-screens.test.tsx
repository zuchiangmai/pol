// @vitest-environment happy-dom
//
// 日志's screens as V0.2's view draws them, under the made-up data in
// packages/app-log/test/screens/data.ts: the HTML of each is kept in that
// folder (SCREENS=write writes it), so that the page rewritten after
// DeepSeek Harness can be held to the same HTML. The sheets (导出与导入, 粘贴导入,
// what did not pass, what was not kept, a file shown to copy in a frame) are
// kept as the HTML handed to V0.2's sheet.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LogApi } from "@pol/app-kit/views/log";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import * as data from "../../../app-log/test/screens/data.ts";
import { standInOs } from "../../src/testing.ts";
import { views } from "../../src/views/log/index.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DIR = join(import.meta.dirname, "../../../app-log/test/screens");
const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function api(records: readonly data.Rec[]): LogApi {
  return {
    me: () => data.ME,
    kept: { type: "", limit: 200, list: 0, frame: 0 },
    list: () => records,
    get: (id) => records.find((r) => r.id === id),
    json: data.jsonOf,
    stats: () => (records.length ? data.STATS : { authors: 0, mine: 0, pending: 0, refused: 0 }),
    signer: (type) => data.SIGNERS[type],
    check: async () => data.CHECKED,
    exportText: async () => data.FILE,
    importText: async () => data.IMPORTED,
    give: async () => {},
    take: async () => {},
    watch: () => () => {},
  };
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => setTimeout(resolve, 10));
};

/** Draws 日志 over `records` at `sub`; `then` acts on it; answers the box's HTML, and the HTML handed to the last sheet. */
async function screen(
  records: readonly data.Rec[],
  sub = "",
  then?: (box: HTMLElement, sheet: () => HTMLElement) => Promise<void> | void,
): Promise<{ page: string; sheet: string }> {
  const Page = await views.log?.load();
  if (!Page) throw new Error("no log view");
  let sheet = "";
  let box2 = document.createElement("div");
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const os = standInOs({
    name: (did) => data.nameOf(did),
    sheet: (html, onMount) => {
      sheet = html;
      box2 = document.createElement("div");
      box2.innerHTML = html;
      document.body.append(box2);
      onMount?.(box2, () => box2.remove());
      return () => box2.remove();
    },
  });
  await act(async () => root.render(<Page os={os} api={api(records) as never} sub={sub} renderSlot={(() => null) as never} />));
  await act(settle);
  if (then) {
    await act(async () => then(box, () => box2));
    await act(settle);
  }
  const page = lines(box.innerHTML);
  act(() => root.unmount());
  return { page, sheet: lines(sheet) };
}

const click = (el: Element | null | undefined): void => (el as HTMLElement).click();

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  list: async () => (await screen(data.RECORDS)).page,
  empty: async () => (await screen([])).page,
  // The kinds filter the list: 布告栏's two notices and the pin of the app named 布告栏.
  filtered: async () => (await screen(data.RECORDS, "", (box) => click([...box.querySelectorAll(".lg-type")].find((b) => b.textContent === "布告栏3")))).page,
  // A record opened: what it follows (one held, one not), whom it is to, its data.
  record: async () => (await screen(data.RECORDS, data.cid(6))).page,
  // A removal not sent yet, following a record held.
  removal: async () => (await screen(data.RECORDS, data.cid(2))).page,
  // One the host refused: its word for why.
  refused: async () => (await screen(data.RECORDS, data.cid(4))).page,
  missing: async () => (await screen(data.RECORDS, data.cid(9))).page,
  "menu-sheet": async () => (await screen(data.RECORDS, "", (box) => click(box.querySelector(".lg-more")))).sheet,
  "paste-sheet": async () =>
    (
      await screen(data.RECORDS, "", (box, sheet) => {
        click(box.querySelector(".lg-more"));
        click(sheet().querySelector('[data-m="paste"]'));
      })
    ).sheet,
  "failed-sheet": async () => (await screen(data.RECORDS, "", (box) => click(box.querySelector(".lg-check")))).sheet,
  "refused-sheet": async () =>
    (
      await screen(data.RECORDS, "", async (box, sheet) => {
        click(box.querySelector(".lg-more"));
        click(sheet().querySelector('[data-m="paste"]'));
        (sheet().querySelector("#lgIn") as HTMLTextAreaElement).value = "{}";
        click(sheet().querySelector("[data-yes]"));
      })
    ).sheet,
  // A page in a frame may not download: the file is shown on a sheet to copy.
  "export-sheet": async () => {
    vi.stubGlobal("top", {});
    return (
      await screen(data.RECORDS, "", (box, sheet) => {
        click(box.querySelector(".lg-more"));
        click(sheet().querySelector('[data-m="all"]'));
      })
    ).sheet;
  },
};

for (const [name, draw] of Object.entries(SCREENS)) {
  test(`日志's screen ${name}`, async () => {
    const html = await draw();
    const file = join(DIR, `${name}.html`);
    if (process.env.SCREENS === "write") writeFileSync(file, html);
    expect(html).toBe(readFileSync(file, "utf8"));
  });
}
