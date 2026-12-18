// @vitest-environment happy-dom

import { applyLanguages } from "@pol/locale/words";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { createLoader, openScans } from "../src/client/scans/scan-files.ts";
import { ScansPage } from "../src/client/scans/scans-page.tsx";
import { makeDicom, words, wrap } from "./dicom-make.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeAll(async () => {
  await applyLanguages(["en"]);
});
afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

async function open(files: File[]) {
  const went: string[] = [];
  const net = vi.fn(async () => new Response(null, { status: 500 }));
  vi.stubGlobal("fetch", net);
  const host = document.createElement("div");
  document.body.append(host);
  const load = createLoader(4, async () => {
    throw new Error("jpeg");
  });
  await act(async () => {
    createRoot(host).render(
      <ScansPage deps={{ shell: { go: (p: string) => went.push(p) } } as never} back={() => {}} open={openScans} load={load} />,
    );
  });
  const input = host.querySelector<HTMLInputElement>('input[aria-label="Choose scan files"]') as HTMLInputElement;
  Object.defineProperty(input, "files", { configurable: true, value: files });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(host.querySelector('.h-scan, .h-warn[role="status"]')).not.toBeNull();
  });
  const press = (name: string) => act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(name))?.click());
  return { host, went, net, press };
}

const slice = (n: number, modality: string, series: string) =>
  new File(
    [
      makeDicom(
        {
          524312: `${series}.${n}`,
          524384: modality,
          528446: `${modality} series`,
          2097166: series,
          2097171: String(n),
          2621456: 2,
          2621457: 2,
        },
        words([n, 2, 3, 4]),
      ),
    ],
    `IM${n}`,
  );

it("opens a scan on this device without the network, with CT views only for CT", async () => {
  const { host, net, press, went } = await open([
    slice(1, "CT", "1.1"),
    slice(2, "CT", "1.1"),
    slice(3, "CT", "1.1"),
    slice(1, "MR", "1.2"),
  ]);
  expect(host.textContent).toContain("Image 2 of 3");
  await press("Lung");
  expect([...host.querySelectorAll('[aria-pressed="true"]')].map((b) => b.textContent)).toContain("Lung");
  await press("MR series");
  expect(host.textContent).toContain("MRI · MR series");
  expect(host.textContent).not.toContain("Lung");
  await press("Explain a written report");
  expect(went).toEqual(["health/chat/new"]);
  expect(net).not.toHaveBeenCalled();
});

it("says when a scan's compression can't be shown", async () => {
  const { host } = await open([new File([makeDicom({}, wrap([new Uint8Array(4)]), "1.2.840.10008.1.2.4.90")], "IM1")]);
  expect(host.querySelector(".h-warn")?.textContent).toContain("compression that can’t be shown");
});
