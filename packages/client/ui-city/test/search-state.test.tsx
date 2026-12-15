// @vitest-environment happy-dom

import type { AppCommandBus } from "@pol/contract/app";
import { appId } from "@pol/contract/market";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { useCitySearch } from "../src/client/use-search.ts";
import type { CommandPaletteFace } from "../src/model.ts";

const apps = ["events", "archive", "demos"].map((name) => ({
  id: appId("pol", name),
  publisher: "pol",
  name,
  path: "/" + name,
  title: name,
  icon: "",
  color: "",
  for: name === "demos" ? ["coordinator"] : [],
}));
const city = { did: "city", me: "reader", apps, roles: ["coordinator"], resident: true, loaded: true };

function View({
  searchBus,
  q,
  scope = city,
  filter = "",
  watch,
}: {
  watch?: CommandPaletteFace["watchSearch"];
  searchBus: () => AppCommandBus;
  q: string;
  scope?: typeof city;
  filter?: string;
}) {
  const result = useCitySearch(searchBus, q, filter, scope, watch);
  return (
    <>
      {result.batches.flatMap((b) => b.matches?.map((hit) => hit.title) ?? []).join(",")}/{result.failed.join(",")}/
      {result.pending ? "busy" : result.syncing ? "syncing" : "done"}
    </>
  );
}

test("slow or failed sources cannot override a new query, leak previous results, or block other sources", async () => {
  vi.useFakeTimers();
  const box = document.createElement("div");
  const root = createRoot(box);
  let resolveOld: () => void = () => {};
  const invoke = vi.fn<AppCommandBus["invoke"]>(async (id, _cmd, args) => {
    const query = String(args?.query);
    if (id === appId("pol", "archive")) throw new Error("unavailable");
    if (id === appId("pol", "events")) {
      if (query === "slow")
        await new Promise<void>((done) => {
          resolveOld = done;
        });
      return { ok: true, data: { items: [{ slug: "one", title: "event " + query }] } };
    }
    return { ok: true, data: { items: [{ key: "a", bot: "pol", text: "private " + query }] } };
  });
  const bus: AppCommandBus = { invoke, listApps: async () => [], describeApp: async () => undefined };
  const searchBus = () => bus;
  const tick = () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
  try {
    act(() => root.render(<View searchBus={searchBus} q="skip" />));
    act(() => root.render(<View searchBus={searchBus} q="slow" />));
    expect(invoke).not.toHaveBeenCalled();
    await tick();
    expect(invoke).toHaveBeenCalledTimes(3);
    expect(box.textContent).toContain("private slow/archive/busy");
    act(() => root.render(<View searchBus={searchBus} q="latest" />));
    expect(box.textContent).not.toContain("slow");
    await tick();
    await act(async () => resolveOld());
    expect(box.textContent).not.toContain("slow");
    expect(box.textContent).toContain("event latest");
    expect(box.textContent).toContain("private latest");
    expect(box.textContent).toContain("/archive/done");
    act(() => root.render(<View searchBus={searchBus} q="latest" scope={{ ...city, me: "visitor", roles: [] }} />));
    expect(box.textContent).not.toContain("private");
    await tick();
    expect(box.textContent).toBe("event latest/archive/done");
    invoke.mockClear();
    act(() => root.render(<View searchBus={searchBus} q="new" filter="apps" />));
    await tick();
    expect(invoke).not.toHaveBeenCalled();
    act(() => root.render(<View searchBus={searchBus} q="slow" filter="events" />));
    await tick();
    expect(invoke).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(box.textContent).toBe("/events/done");
    await act(async () => resolveOld());
    expect(box.textContent).toBe("/events/done");
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
  }
});

test("open searches update empty and partial results by source, including changes during a slow refresh", async () => {
  vi.useFakeTimers();
  const box = document.createElement("div");
  const root = createRoot(box);
  const listeners = new Map<string, (dirty: boolean, syncing: boolean) => void>();
  const watch: NonNullable<CommandPaletteFace["watchSearch"]> = (name, notify) => {
    listeners.set(name, notify);
    return () => {
      listeners.delete(name);
    };
  };
  const titles: string[] = [];
  let release: () => void = () => {};
  const invoke = vi.fn<AppCommandBus["invoke"]>(async (id) => {
    if (id !== appId("pol", "archive")) return { ok: true, data: { items: [{ slug: "one", title: "Other" }] } };
    const items = titles.map((title) => ({ code: title, title }));
    if (items.length === 2)
      await new Promise<void>((done) => {
        release = done;
      });
    return { ok: true, data: { items } };
  });
  const bus: AppCommandBus = { invoke, listApps: async () => [], describeApp: async () => undefined };
  const searchBus = () => bus;
  const tick = () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
  const notify = (dirty = true, syncing = true) => act(() => listeners.get("archive")?.(dirty, syncing));
  try {
    act(() => root.render(<View q="Zu" searchBus={searchBus} watch={watch} />));
    await tick();
    expect(box.textContent).toBe("Other//done");
    notify(false);
    expect(box.textContent).toBe("Other//syncing");
    titles.push("A");
    notify();
    notify();
    notify();
    await tick();
    expect(box.textContent).toContain("A");
    expect(invoke).toHaveBeenCalledTimes(4);
    titles.push("B");
    notify();
    await tick();
    titles.push("C");
    notify(true, false);
    await tick();
    expect(invoke).toHaveBeenCalledTimes(5);
    expect(box.textContent).toContain("A");
    await act(async () => release());
    await tick();
    expect(box.textContent).toBe("Other,A,B,C//done");
    expect(invoke).toHaveBeenCalledTimes(6);
    notify();
    act(() => root.render(<View q="" searchBus={searchBus} watch={watch} />));
    expect(listeners.size).toBe(0);
    await tick();
    expect(invoke).toHaveBeenCalledTimes(6);
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
  }
});
