// @vitest-environment happy-dom
//
// Icon, Qr and Sigil, the components the shell draws its own icons, QR codes
// and people's marks with, draw what the kernel's DOM renderer drew for an
// app's `icon`, `qr` and `sigil` (kernel-drew.json, recorded from it before it
// was deleted), and refuse what it refused.

import { RenderError } from "@pol/contract/view";
import { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import { Icon, Qr, Sigil } from "../../src/tree/index.ts";
import drew from "./kernel-drew.json" with { type: "json" };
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

test("each draws what the kernel drew", async () => {
  const same = async (element: ReactElement, name: keyof typeof drew.figures): Promise<void> =>
    expect(await drawn(element)).toBe(drew.figures[name]);
  const did = "did:zu:p5zgkpnoari25tsncyar75vb";
  await same(<Icon name="i-left" />, "icon i-left");
  await same(<Icon name="p-heroes" className="pic" />, "icon p-heroes pic");
  await same(<Qr value="https://zuzalu.ink/invite/abc" />, "qr invite");
  await same(<Qr value={did} className="k-qr" />, "qr did k-qr");
  await same(<Sigil value="did:zu:aaaa" />, "sigil aaaa");
  await same(<Sigil value={did} size={22} className="me" />, "sigil did 22 me");
});

test("each refuses what the kernel refused, with its words", async () => {
  await expect(drawn(<Icon name="../x" />)).rejects.toMatchObject({ name: "RenderError", message: "not an icon name: ../x" });
  await expect(drawn(<Qr value={"x".repeat(8000)} />)).rejects.toBeInstanceOf(RenderError);
  await expect(drawn(<Sigil value="did:zu:a" size={0} />)).rejects.toMatchObject({ message: "<sigil> takes a size in pixels" });
});
