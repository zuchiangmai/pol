// @vitest-environment happy-dom

import { runInNewContext } from "node:vm";
import { expect, test, vi } from "vitest";
import { previewDocument } from "../src/site-assets.ts";

test("fragment links scroll within the assistant preview, including links added after rendering", () => {
  const html = previewDocument('<main id="opening"></main><a href="#opening"><span>Back to top</span></a>', []);
  document.body.innerHTML = html;
  const script = document.querySelector("script[data-garden-preview-links]")?.textContent;
  if (!script) throw new Error("Missing preview navigation");
  const scrollTo = vi.fn();
  const frame = Object.assign(new EventTarget(), { scrollTo });
  runInNewContext(script, { window: frame, document });
  const section = document.querySelector("main");
  const label = document.querySelector("a span");
  if (!section || !label) throw new Error("Missing page");
  const scroll = vi.spyOn(section, "scrollIntoView");
  function click(target: Element, options: MouseEventInit = {}, handled = false) {
    const event = new MouseEvent("click", { cancelable: true, ...options });
    if (handled) event.preventDefault();
    Object.defineProperty(event, "target", { value: target });
    frame.dispatchEvent(event);
    return event.defaultPrevented;
  }
  expect(click(label)).toBe(true);
  expect(scroll).toHaveBeenCalledOnce();
  const link = document.createElement("a");
  document.body.append(link);
  section.id = "首 屏";
  link.href = "#" + encodeURIComponent(section.id);
  expect(click(link)).toBe(true);
  expect(scroll).toHaveBeenCalledTimes(2);
  click(link, {}, true);
  expect(click(link, { metaKey: true })).toBe(false);
  expect(scroll).toHaveBeenCalledTimes(2);
  for (const fragment of ["#top", "#"]) {
    link.href = fragment;
    expect(click(link)).toBe(true);
  }
  expect(scrollTo).toHaveBeenCalledTimes(2);
  link.href = "#missing%";
  expect(click(link)).toBe(true);
  link.href = "https://example.org/#top";
  expect(click(link)).toBe(false);
  expect(scrollTo).toHaveBeenCalledTimes(2);
});
