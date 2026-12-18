// @vitest-environment happy-dom

import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { HomeComposer } from "../src/client/composer.tsx";
import { GardenCanvas } from "../src/client/garden-canvas.tsx";
import { demosUiStore, draftFor } from "../src/client/store.ts";
import type { DemosSnapshot } from "../src/model.ts";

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

test("GardenCanvas prefills defaultSeat when deploying a revised visa webpage", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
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
        defaultSeat="@alice"
        previewGarden={previewGarden}
        saveGarden={saveGarden}
        gardenSeats={gardenSeats}
        deployGarden={deployGarden}
        go={() => {}}
        toast={() => {}}
        t={((key: string) => key) as never}
        renderSlot={((_slot: string, _owner: unknown, opts?: { fallback?: unknown }) => opts?.fallback ?? null) as never}
        close={() => {}}
      />,
    );
    await vi.waitFor(() => expect(host.querySelector(".dm-canvas-foot [data-variant=primary]")?.textContent).toBe("Save Draft"));
    const deployEntry = [...host.querySelectorAll(".dm-canvas-foot button")].find(
      (b) => b.textContent === "Deploy Personal Page",
    ) as HTMLButtonElement;
    deployEntry.click();
    await vi.waitFor(() => expect((host.querySelector("input.dm-garden-seat") as HTMLInputElement | null)?.value).toBe("@alice"));
  } finally {
    root.unmount();
    host.remove();
  }
});

test("HomeComposer attaches an unclaimed visa webpage in a new chat as Selected-Garden attachments", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const store = demosUiStore().create();
  const snap: DemosSnapshot = {
    ready: true,
    busy: false,
    mode: "agent",
    connection: "ready",
    me: "did:zu:coord",
    city: "did:zu:city",
    canManageCity: true,
    cityClosed: false,
    scope: "self",
    webEnabled: true,
    bots: [{ id: "pol", name: "Pol", icon: "bot", scope: "self", role: "general", prompt: "", plugins: ["garden"], updatedAt: 1 }],
    activeBot: { id: "pol", name: "Pol", icon: "bot", scope: "self", role: "general", prompt: "", plugins: ["garden"], updatedAt: 1 },
    deletedBots: [],
    pinnedBots: [],
    hiddenBots: [],
    unreadBots: [],
    botOrder: ["pol"],
    managedBotIds: [],
    botStatuses: {},
    plugins: [{ app: "garden", title: "Garden", summary: "Website", commands: {} }],
    disabledPlugins: [],
    tasks: [],
    libraryTasks: [],
    starredItems: [],
    receipts: [],
    memories: [],
    routines: [],
  };
  const gardenSeats = vi.fn(async () => ({ ok: true as const, data: { seats: [{ cid: "bafkreialice", name: "alice" }] } }));
  const gardenDraft = vi.fn(async () => ({
    ok: true as const,
    data: {
      draft: {
        owner: "did:seat:bafkreialice",
        rev: 0,
        handle: "alice",
        files: [
          { path: "/index.html", type: "text/html", bytes: new TextEncoder().encode("<h1>Alice</h1>") },
          { path: "/cover.jpg", type: "image/jpeg", bytes: Uint8Array.of(255, 216, 255) },
        ],
      },
    },
  }));
  const dispatched: Array<{ attachments?: readonly { name: string; text?: string }[] }> = [];
  const dispatch = vi.fn(async (input: { attachments?: readonly { name: string; text?: string }[] }) => {
    dispatched.push(input);
    return {
      ok: true as const,
      data: {
        job: "job-new",
        bot: "pol",
        state: "queued",
        mode: "agent" as const,
        owner: "did:zu:coord",
        scope: "self" as const,
        role: "general" as const,
      },
    };
  });
  const onAttachVisa = vi.fn();
  const noop = vi.fn(async () => ({ ok: true as const, data: {} }));
  const t = ((key: string, vars?: Record<string, string>) =>
    vars ? key.replace(/\{(\w+)\}/g, (_, name: string) => vars[name] ?? "") : key) as never;
  const render = () => {
    const state = store.getSnapshot();
    const ui = { ...state, ...draftFor(state, "self:pol") };
    flushSync(() =>
      root.render(
        <HomeComposer
          attachmentInput={{ takeFiles: () => {}, onPaste: () => {} }}
          gardenDraft={gardenDraft}
          gardenSeats={gardenSeats}
          onAttachVisa={onAttachVisa}
          rows={[]}
          snap={snap}
          ui={ui}
          skipQuestion={false}
          isWebLocked={false}
          uiActions={store.actions}
          configure={noop as never}
          dispatch={dispatch as never}
          answer={noop as never}
          steer={noop as never}
          resume={noop as never}
          handoffBot={noop as never}
          stop={noop as never}
          toast={() => {}}
          t={t}
        />,
      ),
    );
  };
  const off = store.subscribe(render);
  try {
    render();
    flushSync(() => store.actions.setPlusOpen(true));
    const attachVisaBtn = [...host.querySelectorAll(".dm-plus-popover button")].find(
      (b) => b.textContent === "Attach Visa Page",
    ) as HTMLButtonElement;
    expect(attachVisaBtn).toBeDefined();
    flushSync(() => attachVisaBtn.click());

    await vi.waitFor(() => expect(gardenSeats).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(host.textContent).toContain("@alice"));
    const aliceChip = [...host.querySelectorAll("button")].find((b) => b.textContent === "@alice") as HTMLButtonElement;
    aliceChip.click();

    await vi.waitFor(() => expect(gardenDraft).toHaveBeenCalledWith({ bot: "pol", seat: "@alice" }));
    await vi.waitFor(() => expect(host.querySelector(".dm-composer-quote blockquote")?.textContent).toBe("Garden · @alice"));
    expect(onAttachVisa).toHaveBeenCalledWith("alice");

    flushSync(() => store.actions.setDraft("self:pol", "Update the hero subtitle only."));
    const form = host.querySelector("form.dm-composer-wrap") as HTMLFormElement;
    flushSync(() => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));

    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(1));
    const sent = dispatched[0]?.attachments;
    expect(sent?.map((a) => a.name)).toEqual(["Selected-Garden.html", "cover.jpg", "Selected-Garden.json"]);
    expect(JSON.parse(sent?.[2]?.text ?? "[]")).toEqual([
      { path: "/index.html", name: "Selected-Garden.html" },
      { path: "/cover.jpg", name: "cover.jpg" },
    ]);
  } finally {
    off();
    root.unmount();
    host.remove();
  }
});
