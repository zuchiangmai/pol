// @vitest-environment happy-dom

import { prepareWorkerPlugin, SandboxError } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { createElement, type ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import * as uiTree from "../src/client/index.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

let root: Context | undefined;
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
  await root?.fiber.dispose();
  root = undefined;
  document.body.replaceChildren();
});

test("third-party Worker slot.fill bridges into dsh ctx.slots via ui-tree, handles callbacks, enforces grants, and unmounts cleanly", async () => {
  await applyLanguages(["zh-Hans"]);
  root = new Context();
  await root.plugin(ViewService, { open: ["home.apps", "app.page"] });
  expect("show" in root.views).toBe(false);
  expect("shown" in root.views).toBe(false);

  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root, { city: "did:zu:city", label: "清迈" });
  await root.plugin(uiTree);

  const host = root;
  host.slots.inject("main", () =>
    host.slots.register(
      {
        name: "main",
        key: "events",
        locale: "os",
        children: { "events.poap": { kind: "list", scope: "root" } },
      },
      ({ renderSlot }: { readonly renderSlot: (name: "events.poap", owner: { readonly sub: string }) => ReactNode }) =>
        createElement("div", { className: "ev-host" }, renderSlot("events.poap", { sub: "did:zu:ada~ev1" })),
    ),
  );
  frame.open("events", "did:zu:ada~ev1");
  await vi.waitFor(() => expect(frame.box.querySelector(".ev-host")).not.toBeNull());

  const workerCode = `(require) => {
    const { cell } = require("@pol/contract/source");
    const { v } = require("@pol/view");
    return {
      name: "third-badge",
      inject: ["views"],
      grants: { slots: ["events.poap"] },
      apply(ctx) {
        let clicks = 0;
        const view = cell(null);
        const update = () => {
          view.set(
            v("div", { class: "third-poap-card" },
              v("span", { class: "badge-count" }, "已领 " + clicks),
              v("button", { class: "claim-btn", onClick: () => { clicks += 1; update(); } }, "领取徽章")
            )
          );
        };
        update();
        ctx.slots.fill("events.poap", view);
      }
    };
  }`;

  const denied = await prepareWorkerPlugin("ungranted-badge", workerCode, { publisher: "did:zu:bob" });
  cleanups.push(() => denied.dispose());
  await expect(root.plugin(denied.plugin)).rejects.toThrow(SandboxError);

  const allowed = await prepareWorkerPlugin("third-badge", workerCode, { publisher: "did:zu:bob" });
  cleanups.push(() => allowed.dispose());
  const grantedCtx = root.intercept("slots", ["events.poap"]);
  const workerFiber = grantedCtx.plugin(allowed.plugin);
  await workerFiber;

  await vi.waitFor(() => expect(frame.box.querySelector(".ev-host .third-poap-card .badge-count")?.textContent).toBe("已领 0"));

  (frame.box.querySelector(".ev-host .claim-btn") as HTMLElement).click();
  await vi.waitFor(() => expect(frame.box.querySelector(".ev-host .third-poap-card .badge-count")?.textContent).toBe("已领 1"));

  await workerFiber.dispose();
  await allowed.dispose();
  await vi.waitFor(() => expect(frame.box.querySelector(".ev-host .third-poap-card")).toBeNull());
});
