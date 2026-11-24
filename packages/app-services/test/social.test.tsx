// @vitest-environment happy-dom
//
// Tests social platform connection rows and the `SocialSheet` authorization flow
// in `packages/app-services`.

import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { ServicesSection } from "../src/client/section.tsx";
import type { Services, SocialLoginInput, SocialPlatform } from "../src/model.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => document.body.replaceChildren());

test("social account rows open SocialSheet, submit credentials, and support two-step disconnect", async () => {
  const logins: [SocialPlatform, SocialLoginInput][] = [];
  const logouts: SocialPlatform[] = [];
  const openedUrls: string[] = [];

  const services: Services = {
    rows: [
      { name: "bsky", sources: [{ id: "city", kind: "city", label: "清迈" }], chosen: undefined, active: "city" },
      { name: "x", sources: [{ id: "city", kind: "city", label: "清迈" }], chosen: undefined, active: "city" },
    ],
    cards: [],
    loose: [],
    social: [
      { platform: "bsky", on: false, broken: false, authKind: "password", queued: 0 },
      {
        platform: "x",
        on: true,
        broken: false,
        authKind: "oauth",
        queued: 2,
        account: { id: "u1", handle: "kant_zu", name: "Kant" },
      },
    ],
  };

  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const kit = standardKit({
    useCity: hookOf({ did: "did:zu:city", name: "清迈", loaded: true, resident: true, roles: [] }),
  });

  await act(async () =>
    root.render(
      <ServicesSection
        {...kit}
        section="services"
        place="pane"
        home="/settings/hall"
        useServices={hookOf(services)}
        choose={async () => {}}
        setKey={async () => {}}
        deleteKey={async () => {}}
        importEnv={async () => 0}
        socialAuth={async (p) => ({ kind: "oauth", url: `https://example.com/oauth/${p}` })}
        socialLogin={async (p, input) => {
          logins.push([p, input]);
        }}
        socialLogout={async (p) => {
          logouts.push(p);
        }}
        openExternal={(url) => openedUrls.push(url)}
        t={domain("pol-services")}
      />,
    ),
  );

  expect(box.textContent).toContain("社交平台账号");
  expect(box.textContent).toContain("已连接 @kant_zu · 2 条排期中");

  const socialButtons = [...box.querySelectorAll(".sv-social-list .sv-action")] as HTMLButtonElement[];
  expect(socialButtons).toHaveLength(2);

  // Click Bluesky row -> fill handle & password -> submit.
  await act(async () => socialButtons[0]?.click());
  const inputs = [...document.querySelectorAll(".ui-sheet input")] as HTMLInputElement[];
  const setVal = (el: HTMLInputElement, val: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(el, val);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };
  await act(async () => {
    if (inputs[0]) setVal(inputs[0], "kant.bsky.social");
    if (inputs[1]) setVal(inputs[1], "xxxx-yyyy-zzzz");
  });
  const saveBtn = document.querySelector('.ui-sheet button[type="submit"]') as HTMLButtonElement;
  await act(async () => saveBtn.click());
  expect(logins).toEqual([["bsky", { kind: "password", handle: "kant.bsky.social", secret: "xxxx-yyyy-zzzz" }]]);

  // Click X row -> test OAuth redirect button and two-step disconnect.
  await act(async () => socialButtons[1]?.click());
  const oauthBtn = [...document.querySelectorAll(".ui-sheet button")].find((b) => b.textContent === "跳转授权") as HTMLButtonElement;
  await act(async () => oauthBtn.click());
  expect(openedUrls).toEqual(["https://example.com/oauth/x"]);

  const disconnectBtn = [...document.querySelectorAll(".ui-sheet button")].find((b) => b.textContent === "断开连接") as HTMLButtonElement;
  await act(async () => disconnectBtn.click());
  expect(logouts).toEqual([]);
  const confirmBtn = [...document.querySelectorAll(".ui-sheet button")].find(
    (b) => b.textContent === "再点一次确认断开",
  ) as HTMLButtonElement;
  await act(async () => confirmBtn.click());
  expect(logouts).toEqual(["x"]);

  act(() => root.unmount());
});
