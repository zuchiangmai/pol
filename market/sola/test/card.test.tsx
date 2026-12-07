// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages, domain } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hookOf, standardKit } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { SolaCard, SolaQuick, solaTelemetryOf } from "../src/client/card.tsx";
import * as client from "../src/client/index.ts";
import { type SolaCommandOps, solaCommands } from "../src/commands.ts";
import { NOT_IN_OFFICE, type SolaLayer, type SolaModel } from "../src/model.ts";
import { layerOf } from "./screens/draw.tsx";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let reactRoot: Root | undefined;
let cordisRoot: Context | undefined;

afterEach(async () => {
  if (reactRoot) act(() => reactRoot?.unmount());
  reactRoot = undefined;
  if (cordisRoot) await cordisRoot.fiber.dispose();
  cordisRoot = undefined;
  document.body.replaceChildren();
});

function healthyLayer(): SolaLayer {
  const base = layerOf();
  return {
    ...base,
    served: true,
    status: {
      on: true,
      here: true,
      broken: false,
      account: { id: "acc-1", name: "zcm-bot", address: "0x1234567890abcdef" },
      host: "zuchiangmai.com",
      events: {
        e1: { state: "sent", at: 1_700_000_000_000 },
        e2: { state: "sent", at: 1_700_000_100_000 },
      },
      auto: { key: "auto-1", ok: true },
    },
  };
}

test("derives healthy 5-dot telemetry vs alert telemetry for token expiry, disconnected state, and failed deliveries", () => {
  const ok = solaTelemetryOf(healthyLayer());
  expect(ok.alert).toBe(false);
  expect(ok.kind).toBe("healthy");
  expect(ok.dots).toBe("● ● ● ● ●");
  expect(ok.synced).toBe(2);

  const expired = solaTelemetryOf({
    ...healthyLayer(),
    status: { ...(healthyLayer().status as NonNullable<SolaLayer["status"]>), broken: true },
  });
  expect(expired.alert).toBe(true);
  expect(expired.kind).toBe("token");
  expect(expired.dots).toBe("● ● ✕ ✕ ✕");

  const disconnected = solaTelemetryOf({ ...healthyLayer(), bind: null });
  expect(disconnected.alert).toBe(true);
  expect(disconnected.kind).toBe("disconnected");
  expect(disconnected.dots).toBe("● ● ✕ ✕ ✕");

  const firstEv = [...healthyLayer().events.values()][0];
  const withFail = solaTelemetryOf({
    ...healthyLayer(),
    status: {
      ...(healthyLayer().status as NonNullable<SolaLayer["status"]>),
      events: {
        [firstEv?.id ?? "ev-fail"]: { state: "failed", said: "Rate limited" },
        e1: { state: "sent" },
      },
    },
  });
  expect(withFail.alert).toBe(true);
  expect(withFail.kind).toBe("failed");
  expect(withFail.failed).toBe(1);
  expect(withFail.dots).toBe("● ● ✕ ✕ ✕");
});

test("renders SolaCard healthy vs tinted alert states and SolaQuick retry + settings navigation", async () => {
  await applyLanguages(["en"]);
  const t = domain("sola");
  const box = document.createElement("div");
  document.body.append(box);
  reactRoot = createRoot(box);

  act(() =>
    reactRoot?.render(
      <SolaCard
        {...standardKit()}
        size="small"
        mark={{ icon: "p-layers", ground: "p-layers" }}
        name="Social Layer"
        useLayer={hookOf(healthyLayer())}
        t={t}
      />,
    ),
  );
  expect(box.querySelector(".dc")?.hasAttribute("data-tinted")).toBe(false);
  expect(box.querySelector(".sl-w-dots")?.textContent).toBe("● ● ● ● ●");
  expect(box.querySelector(".sl-w-state")?.textContent).toBe("Connected");

  const firstEv = [...healthyLayer().events.values()][0];
  const alertLayer: SolaLayer = {
    ...healthyLayer(),
    status: {
      ...(healthyLayer().status as NonNullable<SolaLayer["status"]>),
      events: {
        [firstEv?.id ?? "ev-fail"]: { state: "failed", said: "Gateway timeout" },
      },
    },
  };

  act(() =>
    reactRoot?.render(
      <SolaCard
        {...standardKit()}
        size="small"
        mark={{ icon: "p-layers", ground: "p-layers" }}
        name="Social Layer"
        useLayer={hookOf(alertLayer)}
        t={t}
      />,
    ),
  );
  expect(box.querySelector(".dc")?.hasAttribute("data-tinted")).toBe(true);
  expect(box.querySelector(".sl-w-dots")?.textContent).toBe("● ● ✕ ✕ ✕");
  expect(box.querySelector(".sl-w-state")?.textContent).toBe("1 failed");

  const retried: string[] = [];
  const visited: string[] = [];
  act(() =>
    reactRoot?.render(
      <SolaQuick
        {...standardKit()}
        mark={{ icon: "p-layers", ground: "p-layers" }}
        name="Social Layer"
        close={() => {}}
        go={(href) => visited.push(href)}
        useLayer={hookOf(alertLayer)}
        retry={async (e) => {
          retried.push(e.id);
        }}
        t={t}
      />,
    ),
  );

  const retryBtn = [...box.querySelectorAll("button")].find((b) => b.textContent === "Retry");
  expect(retryBtn).toBeDefined();
  await act(async () => retryBtn?.click());
  expect(retried).toEqual([firstEv?.id]);

  const acctBtn = [...box.querySelectorAll("button")].find((b) => b.textContent === "Account Settings");
  const openBtn = [...box.querySelectorAll("button")].find((b) => b.textContent === "Open Social Layer ↗");
  act(() => acctBtn?.click());
  act(() => openBtn?.click());
  expect(visited).toEqual(["/embassy/channels", "/curate/sola"]);
});

test("registers sola/status in desk.widget and desk.quick on admin page and removes on dispose", async () => {
  await applyLanguages(["en"]);
  cordisRoot = new Context();
  await cordisRoot.use(ViewService);
  await cordisRoot.use(renderer);
  await cordisRoot.use(locale);
  await framed(cordisRoot);
  await cordisRoot.use(client);

  const layerCell = cell(healthyLayer());
  const boardCell = cell({ may: true, served: true, read: null });
  const noop = async (): Promise<never> => {
    throw new Error(NOT_IN_OFFICE);
  };
  const ops: Omit<SolaCommandOps, "readLayer" | "readBoard"> = {
    save: noop,
    choose: noop,
    setRule: noop,
    pick: noop,
    bindGroup: noop,
    unbindGroup: noop,
    follow: noop,
    unfollow: noop,
    skip: noop,
    take: noop,
    follow2: noop,
    autoOn: noop,
    autoOff: noop,
    linkAccount: noop,
    unlinkAccount: noop,
    connectWallet: async () => ({ account: null }),
    requestCode: noop,
    login: async () => ({ account: null }),
    logout: noop,
    retry: noop,
    pull: async () => [],
    peek: async () => null,
    group: async () => null,
    searchGroups: async () => [],
    accountGroups: async () => [],
  };
  const model: SolaModel = {
    sources: { layer: layerCell, board: boardCell },
    commands: solaCommands({
      readLayer: async () => layerCell.getSnapshot(),
      readBoard: async () => boardCell.getSnapshot(),
      ...ops,
    }),
    refresh: async () => {},
  };

  cordisRoot.slots.register(
    {
      name: "main",
      key: "Desk",
      children: {
        "desk.widget": { kind: "list", scope: "root" },
        "desk.quick": { kind: "list", scope: "root" },
      },
      inject: () => ({}),
    },
    ({ renderSlot }) => {
      void renderSlot;
      return null;
    },
  );

  const app = cordisRoot.use(guarded({ apply: (c: Context) => void c.provide("model.sola", model) }, "sola"));
  await app;

  await vi.waitFor(() => {
    expect(cordisRoot?.slots.entriesOfSlot("desk.widget").map((e) => e.options.id)).toEqual(["sola/status"]);
  });
  expect(cordisRoot.slots.entriesOfSlot("desk.quick").map((e) => e.options.id)).toEqual(["sola/status"]);

  const [entry] = cordisRoot.slots.entriesOfSlot("desk.widget");
  const injected = entry?.inject?.() as { widget?: { shape: string; shapes?: string[]; page?: string; for?: string[] } };
  expect(injected.widget?.shape).toBe("small");
  expect(injected.widget?.shapes).toEqual(["medium"]);
  expect(injected.widget?.page).toBe("admin");
  expect(injected.widget?.for).toEqual(["coordinator", "curator"]);

  await app.dispose();
  await vi.waitFor(() => expect(cordisRoot?.slots.entriesOfSlot("desk.widget")).toEqual([]));
  expect(cordisRoot.slots.entriesOfSlot("desk.quick")).toEqual([]);
});
