// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { stayOnWeb, staysOnWeb } from "../src/client/get-app.ts";
import { GetApp } from "../src/client/get-app-page.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const noNavigation = (e: Event): void => {
  if (e.target instanceof Element && e.target.closest("a")) e.preventDefault();
};

afterEach(() => {
  document.removeEventListener("click", noNavigation);
  document.body.replaceChildren();
  localStorage.clear();
});

async function draw(stay: () => void) {
  document.addEventListener("click", noNavigation);
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () => root.render(<GetApp os="ios" web="/health/s/kickr-01?web=1" apk={async () => null} open={() => {}} stay={stay} />));
  return { box, unmount: () => act(() => root.unmount()) };
}

test("going back to the web page remembers to stay there only when 'don't show again' is ticked", async () => {
  const stay = vi.fn();
  const { box, unmount } = await draw(stay);
  const web = box.querySelector<HTMLAnchorElement>(".h-get-web");
  const tick = box.querySelector<HTMLInputElement>(".h-get-quiet input");
  expect(web?.getAttribute("href")).toBe("/health/s/kickr-01?web=1");
  expect(tick?.checked).toBe(false);
  await act(async () => web?.click());
  expect(stay).not.toHaveBeenCalled();
  await act(async () => tick?.click());
  expect(tick?.checked).toBe(true);
  await act(async () => web?.click());
  expect(stay).toHaveBeenCalledTimes(1);
  unmount();
});

test("the choice to stay on the web is kept in this browser", () => {
  expect(staysOnWeb()).toBe(false);
  stayOnWeb();
  expect(staysOnWeb()).toBe(true);
});
