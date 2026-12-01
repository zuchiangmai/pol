// @vitest-environment happy-dom

import { cell, type Tile } from "@pol/app-kit";
import { guarded } from "@pol/boot/sandbox";
import { healthBundle, bundle as pageBundle } from "@pol/bundle-page";
import * as locale from "@pol/locale";
import { framed } from "@pol/page-testing";
import { Context } from "cordis";
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { MainProps } from "../src/index.ts";
import * as renderer from "../src/renderer.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

let root: Context | undefined;

afterEach(async () => {
  await root?.fiber.dispose();
  root = undefined;
  document.body.replaceChildren();
});

type ProbeProps = MainProps<object, "os">;

function ProbePage({ useMe, useApps, useLink, useName, useAvatar, useTile }: ProbeProps): ReactNode {
  const me = useMe((m) => m.did ?? "anon");
  const apps = useApps((list) => list.map((a) => a.title).join(","));
  const link = useLink((s) => s);
  const name = useName("did:zu:ada");
  const avatar = useAvatar("did:zu:ada");
  const curateTile = useTile("curate");
  const hallTile = useTile("hall");
  return (
    <div id="probe">
      <span id="me">{me}</span>
      <span id="apps">{apps}</span>
      <span id="link">{link}</span>
      <span id="name">{name}</span>
      <span id="avatar">{avatar ? "set" : "none"}</span>
      <span id="curate-tile">{curateTile ? `${curateTile.waiting}:${curateTile.label}:${String(curateTile.unread)}` : "none"}</span>
      <span id="hall-tile">{hallTile ? `${hallTile.waiting}:${hallTile.label}:${String(hallTile.unread)}` : "none"}</span>
    </div>
  );
}

test("ui-renderer installs portals, root standard hooks, and model.<name> tile sources without UiService or ViewService", async () => {
  const rowIds = (b: { readonly patches: readonly { readonly op: string; readonly row?: { readonly id: string } }[] }) =>
    b.patches.flatMap((p) => (p.op === "insert" && p.row ? [p.row.id] : []));
  expect(rowIds(pageBundle)).not.toContain("ui");
  expect(rowIds(healthBundle)).not.toContain("ui");
  expect(rowIds(healthBundle)).not.toContain("views");

  const host = new Context();
  root = host;
  await host.plugin(renderer);
  await host.plugin(locale);
  const frame = await framed(host, { city: "did:zu:city", label: "清迈" });

  expect(host.get("ui", false)).toBeUndefined();
  expect(host.get("views", false)).toBeUndefined();
  expect(document.querySelector(".ui-portals")).not.toBeNull();

  host.slots.inject("main", () => host.slots.register({ name: "main", key: "probe", locale: "os" }, ProbePage));
  frame.open("probe");

  await vi.waitFor(() => expect(frame.box.querySelector("#probe")).not.toBeNull());
  expect(frame.box.querySelector("#me")?.textContent).toBe("anon");
  expect(frame.box.querySelector("#curate-tile")?.textContent).toBe("none");

  const curateSaid = cell<Tile>({ waiting: 3, label: "3 场待审核" });
  const curateFiber = host.plugin(
    guarded(
      {
        apply(ctx: Context) {
          ctx.provide("model.curate", { sources: {}, tile: curateSaid });
        },
      },
      "curate",
    ),
  );
  await curateFiber;

  const hallSaid = cell<Tile>({ unread: true });
  const hallFiber = root.plugin({
    name: "app-hall",
    apply(ctx: Context) {
      ctx.provide("model.hall", { sources: {}, tile: hallSaid });
    },
  });
  await hallFiber;

  await vi.waitFor(() => expect(frame.box.querySelector("#curate-tile")?.textContent).toBe("3:3 场待审核:false"));
  expect(frame.box.querySelector("#hall-tile")?.textContent).toBe("0::true");

  curateSaid.set({ waiting: 1, label: "1 场待审核", unread: true });
  await vi.waitFor(() => expect(frame.box.querySelector("#curate-tile")?.textContent).toBe("1:1 场待审核:true"));

  await curateFiber.dispose();
  await vi.waitFor(() => expect(frame.box.querySelector("#curate-tile")?.textContent).toBe("none"));
  expect(frame.box.querySelector("#hall-tile")?.textContent).toBe("0::true");

  await root.fiber.dispose();
  root = undefined;
  expect(document.querySelector(".ui-portals")).toBeNull();
});
