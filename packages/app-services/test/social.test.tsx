// @vitest-environment happy-dom

import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { ServicesSection } from "../src/client/section.tsx";
import type { Services } from "../src/model.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => document.body.replaceChildren());

test("social account rows show read-only status and link directly to /post without exposing token paste inputs", async () => {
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
        home="/zuchiangmai.com/settings/hall"
        useServices={hookOf(services)}
        choose={async () => {}}
        setKey={async () => {}}
        deleteKey={async () => {}}
        importEnv={async () => 0}
        t={domain("pol-services")}
      />,
    ),
  );

  expect(box.textContent).toContain("社交平台账号");
  expect(box.textContent).toContain("已连接 @kant_zu · 2 条排期中");
  expect(document.querySelector(".sv-social-form")).toBeNull();

  const socialLinks = [...box.querySelectorAll(".sv-social-list a.sv-action")] as HTMLAnchorElement[];
  expect(socialLinks.map((a) => a.getAttribute("href"))).toEqual(["/zuchiangmai.com/post?connect=bsky", "/zuchiangmai.com/post?connect=x"]);

  act(() => root.unmount());
});
