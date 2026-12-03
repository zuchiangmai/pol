// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";

vi.mock("@pol/qr", () => ({ lens: () => () => {} }));

const { ScanSheet } = await import("../src/client/scan-sheet.tsx");

test("opening the scanner does not focus the paste field, so a phone shows no keyboard over the camera", async () => {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () => root.render(<ScanSheet ask={{ title: "扫描设备码", hint: "对准", onCode: () => true }} close={() => {}} />));
  await act(async () => new Promise((r) => setTimeout(r, 20)));
  const field = document.querySelector(".h-scan-in");
  expect(field).not.toBeNull();
  expect(document.activeElement).not.toBe(field);
  await act(async () => root.unmount());
  box.remove();
});
