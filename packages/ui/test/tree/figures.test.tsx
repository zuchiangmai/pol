// @vitest-environment happy-dom
//
// Icon, Qr and Sigil, the components the shell will draw its own icons, QR
// codes and people's marks with, draw what the kernel draws for an app's
// `icon`, `qr` and `sigil`, and refuse what it refuses.

import { RenderError, renderView, type View, v } from "@pol/device";
import { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import { Icon, Qr, Sigil } from "../../src/tree/index.ts";
import { shown } from "./renderers.tsx";

afterEach(() => {
  document.body.replaceChildren();
});

async function drawn(element: ReactElement): Promise<string> {
  const box = document.createElement("div");
  document.body.append(box);
  let thrown: { error: unknown } | undefined;
  const root = createRoot(box, {
    onUncaughtError: (error) => {
      thrown = { error };
    },
  });
  await act(async () => root.render(element));
  const html = shown(box);
  act(() => root.unmount());
  if (thrown) throw thrown.error;
  return html;
}

const kernel = (view: View): string => {
  const box = document.createElement("div");
  box.append(renderView(view, document));
  return shown(box);
};

test("each draws what the kernel draws", async () => {
  const same = async (element: ReactElement, view: View): Promise<void> => expect(await drawn(element)).toBe(kernel(view));
  const did = "did:zu:p5zgkpnoari25tsncyar75vb";
  await same(<Icon name="i-left" />, v("icon", { name: "i-left" }));
  await same(<Icon name="p-heroes" className="pic" />, v("icon", { name: "p-heroes", class: "pic" }));
  await same(<Qr value="https://zuzalu.ink/invite/abc" />, v("qr", { value: "https://zuzalu.ink/invite/abc" }));
  await same(<Qr value={did} className="k-qr" />, v("qr", { value: did, class: "k-qr" }));
  await same(<Sigil value="did:zu:aaaa" />, v("sigil", { value: "did:zu:aaaa" }));
  await same(<Sigil value={did} size={22} className="me" />, v("sigil", { value: did, size: 22, class: "me" }));
});

test("each refuses what the kernel refuses, with its words", async () => {
  await expect(drawn(<Icon name="../x" />)).rejects.toMatchObject({ name: "RenderError", message: "not an icon name: ../x" });
  await expect(drawn(<Qr value={"x".repeat(8000)} />)).rejects.toBeInstanceOf(RenderError);
  await expect(drawn(<Sigil value="did:zu:a" size={0} />)).rejects.toMatchObject({ message: "<sigil> takes a size in pixels" });
});
