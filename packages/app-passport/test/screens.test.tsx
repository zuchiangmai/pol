// @vitest-environment happy-dom
//
// 护照's booklet draws each screen as kept in screens/, under the made-up
// data in screens/data.ts given as sources: a change to how a screen looks
// shows here, and its kept HTML is changed with it, on purpose. The three
// sheets are the parts library's Sheet (its frame, its title): of them, the
// title is held to the name the dialog had, and the words and the buttons to
// what is kept.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { Met, VisaPage } from "../src/model.ts";
import { props, type Shape } from "./props.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { PassportPage } = await import("../src/client/booklet.tsx");

const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;
const kept = (name: string): string => readFileSync(join(import.meta.dirname, "screens", `${name}.html`), "utf8");

afterEach(() => document.body.replaceChildren());

async function draw(shape: Shape): Promise<{ readonly box: HTMLElement; readonly unmount: () => void }> {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () => root.render(<PassportPage {...props(shape)} />));
  return { box, unmount: () => act(() => root.unmount()) };
}

async function booklet(shape: Shape): Promise<string> {
  const { box, unmount } = await draw(shape);
  const html = lines(box.innerHTML);
  unmount();
  return html;
}

const SCREENS: Readonly<Record<string, Shape>> = {
  booklet: {},
  guest: { guest: true, cities: data.GUEST },
  empty: { cities: [], name: "" },
  visiting: { cities: data.VISITING },
  // A city that closed while the person lived there (zumind 0184), and 申请加入 while the city cannot be reached.
  closed: { cities: data.CLOSED },
  "visiting-offline": { cities: data.VISITING_OFFLINE },
  wide: { wide: true },
  "wide-one": { cities: [data.CITIES[1] as VisaPage], wide: true },
};

for (const [name, shape] of Object.entries(SCREENS)) {
  test(`护照's screen ${name} is as kept`, async () => {
    const out = await booklet(shape);
    // POL_SCREENS=write keeps what is drawn now, for a change of look made on purpose.
    if (process.env.POL_SCREENS === "write") writeFileSync(join(import.meta.dirname, "screens", `${name}.html`), out);
    expect(out).toBe(kept(name));
  });
}

/** The text of some HTML: the words and the buttons, in order. */
const textOf = (html: string): string => {
  const box = document.createElement("div");
  box.innerHTML = html;
  return (box.textContent ?? "").replace(/\s+/g, "");
};
/** A sheet's title, and the text of the rest of it. */
const sheetOf = (sheet: Element): { readonly title: string; readonly text: string } => {
  const copy = sheet.cloneNode(true) as Element;
  const title = copy.querySelector(".ui-sheet-title");
  title?.remove();
  return { title: title?.textContent ?? "", text: textOf(copy.innerHTML) };
};
/** A kept sheet's name (its dialog's, or its heading's), and the text of the rest of it. */
const keptSheet = (name: string): { readonly title: string; readonly text: string } => {
  const box = document.createElement("div");
  box.innerHTML = kept(name);
  const dialog = box.querySelector('[role="dialog"]');
  const heading = box.querySelector("h2");
  heading?.remove();
  return { title: dialog?.getAttribute("aria-label") ?? heading?.textContent ?? "", text: textOf(box.innerHTML) };
};

/** The flat front of each leaf (a phone's width: one page a leaf). */
const fronts = (box: HTMLElement): HTMLElement[] => [...box.querySelectorAll<HTMLElement>(".pf-leaf > .pf-ff > .pf-face")];

for (const [name, index] of [
  ["code-sheet", 3],
  ["code-sheet-holder", 1],
] as const) {
  test(`出示 shows the sheet ${name}, its words as kept, its code a QR of what the model signed`, async () => {
    const { box, unmount } = await draw({});
    await act(async () => fronts(box)[index]?.querySelector("button")?.click());
    await vi.waitFor(() => expect(box.querySelector(".pf-qr svg")).not.toBeNull());
    // Laid over the booklet in its own box, so it takes the booklet's colours.
    const sheet = box.querySelector(".ppf > .ui-sheet.pf-sheet.pf-code") as HTMLElement;
    expect(sheetOf(sheet)).toEqual(keptSheet(name));
    expect(sheet.querySelector(".pf-qr svg")?.getAttribute("aria-label")).toBe("QR");
    unmount();
  });
}

test("扫码 opens the sheet with its words as kept; what is not a code is said under the field", async () => {
  const { box, unmount } = await draw({});
  await act(async () => (box.querySelector(".pf-hd button") as HTMLElement).click());
  const sheet = document.querySelector(".ui-sheet") as HTMLElement;
  expect(sheetOf(sheet)).toEqual(keptSheet("scan-sheet"));
  expect([...sheet.querySelectorAll("button")].map((b) => b.textContent)).toContain("确定");
  // Nothing pasted.
  await act(async () => (sheet.querySelector("[data-ok]") as HTMLElement).click());
  expect(sheet.querySelector(".ui-sheet-error")?.textContent).toBe("请先粘贴");
  unmount();
});

/** A person's code scanned: the person met, laid over the booklet. */
async function met(seen: Met): Promise<HTMLElement> {
  const { box, unmount } = await draw({ took: { kind: "met", met: seen } });
  await act(async () => (box.querySelector(".pf-hd button") as HTMLElement).click());
  const input = document.querySelector(".ui-sheet input") as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "pol:someone");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => (document.querySelector(".ui-sheet [data-ok]") as HTMLElement).click());
  await vi.waitFor(() => expect(box.querySelector(".pf-met")).not.toBeNull());
  // The 扫码 sheet closed once the code was taken.
  expect(document.querySelectorAll(".ui-sheet")).toHaveLength(1);
  const sheet = box.querySelector(".ppf > .ui-sheet.pf-sheet.pf-met")?.cloneNode(true) as HTMLElement;
  unmount();
  return sheet;
}

test("a person's code scanned opens 相遇, its words as kept: 本人 while the code is fresh", async () => {
  expect(sheetOf(await met({ ...data.MET, at: Date.now() }))).toEqual(keptSheet("met-sheet"));
});

test("相遇 of a code signed a while ago says how long ago, and that the city's records cannot be read", async () => {
  const seen = { ...data.MET_OLD, standing: "unknown" as const, at: Date.now() - data.MET_OLD.ago };
  expect(sheetOf(await met(seen))).toEqual(keptSheet("met-sheet-old"));
});
