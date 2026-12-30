// @vitest-environment happy-dom
import { applyLanguages } from "@pol/locale/words";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Deps } from "../src/client/deps.ts";
import { CLIENT, fakeCanteen } from "./canteen-fake.ts";
import { flush, openApp } from "./open-app.tsx";

const BASE = "https://canteen.example.test/canteen";
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await applyLanguages(["en"]);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
  document.body.replaceChildren();
});

const realTimeout = setTimeout;
const until = async (done: () => boolean) => {
  for (let i = 0; i < 300 && !done(); i++) {
    await act(() => new Promise<void>((r) => void realTimeout(r, 10)));
    await flush(10);
  }
  expect(done()).toBe(true);
};

async function open(sub: string, on = true) {
  if (on) {
    vi.stubEnv("VITE_CANTEEN_URL", BASE);
    vi.stubEnv("VITE_CANTEEN_CLIENT", CLIENT);
  }
  const fake = fakeCanteen(BASE);
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) =>
    String(url).startsWith(BASE) ? fake.handle(new Request(url, init)) : new Response("{}"),
  );
  let deps: Deps | null = null;
  const app = await openApp(sub, (d) => {
    deps = d;
  });
  const left: string[] = [];
  (deps as unknown as Deps).leave = (url) => void left.push(url);
  const back = async (member: Parameters<typeof fake.approve>[1]) => {
    history.replaceState(null, "", `/health/healthyliving${new URL(fake.approve(left.at(-1) ?? "", member)).search}`);
    const before = app.went.length;
    await app.show("healthyliving");
    await until(() => app.went.length > before);
  };
  const settle = async () => {
    for (let i = 0; i < 6; i++) {
      await vi.dynamicImportSettled();
      await flush(200);
    }
    await until(() => {
      const v = app.deps.canteen?.view();
      return !v || (!!v.status && !v.busy);
    });
  };
  const connect = async () => {
    const before = left.length;
    await press(app.box, /Continue to Healthy Living/);
    await until(() => left.length > before);
  };
  return { ...app, fake, left, back, settle, connect };
}

const button = (at: Element, name: RegExp) => [...at.querySelectorAll("button")].find((b) => name.test(b.textContent ?? ""));
const press = async (at: Element, name: RegExp) => {
  const b = button(at, name);
  expect(b, String(name)).toBeTruthy();
  await act(async () => b?.click());
  await flush(50);
};

describe("connecting the canteen", () => {
  it("shows no way in anywhere while the canteen has no service", async () => {
    const a = await open("home", false);
    expect(a.deps.canteen).toBeNull();
    for (const sub of ["", "more", "sources", "privacy", "meals", "healthyliving"]) {
      await a.show(sub);
      await a.settle();
      expect(button(a.box, /Connect Healthy Living|Continue to/), sub).toBeUndefined();
      if (sub !== "healthyliving") expect(a.box.textContent, sub).not.toContain("Healthy Living");
    }
  });

  it("goes from the explanation to the canteen and back to the meals", async () => {
    const a = await open("meals");
    await a.settle();
    expect(a.box.textContent).toContain("Payments, balance, phone number and food preferences");
    await a.connect();
    expect(a.left[0]).toContain(`${BASE}/oauth/authorize?`);
    await a.back("member-a");
    expect(a.went.at(-1)).toBe("health/meals");
    expect(location.search).toBe("");
    await a.show("meals");
    await a.settle();
    expect(a.box.querySelector(".h-ct-line")?.textContent).toContain("Updated");
    expect(button(a.box, /Continue to/)).toBeUndefined();
    await a.show("healthyliving");
    await a.settle();
    expect(a.box.textContent).toContain("A***a");
    await press(a.box, /^Delete Meals and Disconnect$/);
    expect(document.body.textContent).toContain("all your synced devices");
  });

  it("keeps the meals card off the dashboard for now, connected or not", async () => {
    const a = await open("");
    await a.settle();
    expect(a.box.querySelector(".h-board-top")).toBeTruthy();
    expect(a.box.querySelector(".h-meal")).toBeNull();
    await a.show("meals");
    await a.settle();
    await a.connect();
    await a.back("member-a");
    await a.show("");
    await a.settle();
    expect((await a.deps.db.rpc.meals({})).length).toBeGreaterThan(0);
    expect(a.box.querySelector(".h-board-top")).toBeTruthy();
    expect(a.box.querySelector(".h-meal")).toBeNull();
  });

  it("stays calm when the member declines", async () => {
    const a = await open("meals");
    await a.settle();
    await a.connect();
    await a.back(null);
    await a.show("meals");
    await a.settle();
    expect(a.box.querySelector(".h-warn")).toBeNull();
    expect(button(a.box, /Continue to Healthy Living/)).toBeTruthy();
  });

  it("says so when a member with saved meals declines", async () => {
    const a = await open("meals");
    await a.settle();
    await a.connect();
    await a.back("member-a");
    await a.show("meals");
    await a.settle();
    await a.deps.canteen?.stop();
    await a.show("healthyliving");
    await a.settle();
    await a.connect();
    await a.show("more");
    await a.back(null);
    await a.show("meals");
    await a.settle();
    expect(a.box.textContent).toContain("isn’t connected on this device");
    expect(a.box.querySelector(".h-note")?.textContent).toMatch(/cancel/i);
  });

  it("tells a member with no meals how the first one appears", async () => {
    const a = await open("meals");
    await a.settle();
    await a.connect();
    await a.back("member-new");
    await a.show("meals");
    await a.settle();
    expect(a.box.textContent).toContain("Show your member code when you order at Healthy Living");
  });
});
