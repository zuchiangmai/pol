// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import type { PostTranslate } from "../src/client/rail.tsx";
import { SendResults } from "../src/client/results.tsx";

const t: PostTranslate = (key, values = {}) => key.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? ""));

afterEach(() => {
  document.body.replaceChildren();
});

test("a send with no answer from the host says the result is not known yet, and does not say the post was not sent", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(
      createElement(SendResults, {
        results: [
          { platform: "ins", label: "Instagram @ada", ok: false, error: "timeout" },
          { platform: "x", label: "X @ada_x", ok: false, error: "Tweet text is too long" },
        ],
        t,
        onClose: () => {},
      }),
    );
  });

  const why = [...host.querySelectorAll(".ps-sent-why")].map((el) => el.textContent);
  expect(why).toEqual(["还没有收到结果，草稿留着；稍后再发，不会重复发出", "没有发出：Tweet text is too long"]);
  await act(async () => root.unmount());
});
