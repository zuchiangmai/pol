// @vitest-environment happy-dom
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { GardenCanvas } from "../src/client/garden-canvas.tsx";

test("GardenCanvas keeps Save Draft primary in review mode and lets coordinators deploy to a reserved visa", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const go = vi.fn();
  const toast = vi.fn();
  const deployGarden = vi.fn(async () => ({ ok: true as const, data: { handle: "alice", cid: "bafkreialice", issued: false } }));
  const gardenSeats = vi.fn(async () => ({ ok: true as const, data: { seats: [{ cid: "bafkreialice", name: "alice" }] } }));
  const previewGarden = vi.fn(async () => ({ ok: true as const, data: { html: "<h1>Alice</h1>", rev: 2, version: "v1" } }));
  const saveGarden = vi.fn(async () => ({ ok: true as const, data: { rev: 3 } }));
  try {
    root.render(
      <GardenCanvas
        job="job-1"
        deliverableId="dlv-1"
        title="Alice"
        previewGarden={previewGarden}
        saveGarden={saveGarden}
        gardenSeats={gardenSeats}
        deployGarden={deployGarden}
        go={go}
        toast={toast}
        t={((key: string) => key) as never}
        renderSlot={((_slot: string, _owner: unknown, opts?: { fallback?: unknown }) => opts?.fallback ?? null) as never}
        close={() => {}}
      />,
    );
    await vi.waitFor(() => expect(host.querySelector(".dm-canvas-foot [data-variant=primary]")?.textContent).toBe("Save Draft"));
    expect(gardenSeats).not.toHaveBeenCalled();

    const deployEntry = [...host.querySelectorAll(".dm-canvas-foot button")].find(
      (b) => b.textContent === "Deploy Personal Page",
    ) as HTMLButtonElement;
    expect(deployEntry).toBeDefined();
    deployEntry.click();

    await vi.waitFor(() => expect(host.querySelector("input.dm-garden-seat")).not.toBeNull());
    expect(gardenSeats).toHaveBeenCalledTimes(1);
    const input = host.querySelector("input.dm-garden-seat") as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "@alice");
    input.dispatchEvent(new Event("input", { bubbles: true }));

    const deployBtn = [...host.querySelectorAll(".dm-canvas-foot button")].find((b) => b.textContent === "Deploy") as HTMLButtonElement;
    await vi.waitFor(() => expect(deployBtn.disabled).toBe(false));
    deployBtn.click();

    await vi.waitFor(() =>
      expect(deployGarden).toHaveBeenCalledWith({ job: "job-1", deliverableId: "dlv-1", version: "v1", seat: "@alice" }),
    );
    await vi.waitFor(() => expect(host.querySelector(".dm-canvas-foot [data-variant=primary]")?.textContent).toBe("Open Page"));
    (host.querySelector(".dm-canvas-foot [data-variant=primary]") as HTMLButtonElement).click();
    expect(go).toHaveBeenCalledWith("/@alice");
  } finally {
    root.unmount();
    host.remove();
  }
});
