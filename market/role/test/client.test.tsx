// @vitest-environment happy-dom

import { type CohortExpr, unwrapOutcome } from "@pol/app-kit";
import { start, type TestDevice } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import * as role from "../src/index.ts";
import type { RoleModel } from "../src/model.ts";

const CITY = "did:zu:city-role-ui";
const COORD = "did:zu:coord-role-ui";

let root: Context;
let device: TestDevice;
afterEach(async () => {
  await root.fiber.dispose();
  device.dispose();
  document.body.replaceChildren();
});

interface AnyPlace {
  register(options: object, component: unknown): () => void;
  entriesOfSlot(name: string): readonly { readonly options: { readonly id?: string } }[];
}

const EmptyPage = (): null => null;

async function mount() {
  await applyLanguages(["en"]);
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  await root.use(client);

  device = start(role, {
    city: CITY,
    me: COORD,
    roles: ["coordinator"],
    residents: [COORD, "did:zu:listener", "did:zu:visitor"],
    offline: true,
    hangHost: true,
  });
  await device.settle();
  const model = device.model<RoleModel>("role");

  const app = root.use(guarded({ apply: (c: Context) => void c.provide("model.role", model) }, "role"));
  await app;
  await vi.waitFor(() => expect(hasMainEntry(root, "role")).toBe(true));

  frame.open("role");
  await vi.waitFor(() => expect(frame.box.querySelector(".rl-frame")).not.toBeNull());
  return { app, frame, model };
}

test("role client mounts into main and embassy.roles, renders tabs cleanly, and tears down on unload", async () => {
  const { app, frame } = await mount();
  expect([...frame.box.querySelectorAll(".rl-tab")].map((tab) => tab.textContent)).toEqual(["Roles", "Rules"]);

  const slots: AnyPlace = root.slots;
  slots.register(
    {
      name: "main",
      key: "embassy",
      children: { "embassy.roles": { kind: "list", scope: "root" } },
      inject: () => ({}),
    },
    EmptyPage,
  );
  await vi.waitFor(() => expect(slots.entriesOfSlot("embassy.roles").map((e) => e.options.id)).toEqual(["role"]));

  await app.dispose();
  await vi.waitFor(() => expect(slots.entriesOfSlot("embassy.roles")).toEqual([]));
  expect(hasMainEntry(root, "role")).toBe(false);
});

function button(label: string, scope: ParentNode = document): HTMLButtonElement {
  const hit = [...scope.querySelectorAll("button")].find((b) => b.textContent === label);
  if (!hit) throw new Error(`Missing button ${label}`);
  return hit;
}

function card(title: string) {
  const hit = [...document.querySelectorAll("article")].find((row) => row.querySelector("h3")?.textContent === title);
  if (!hit) throw new Error(`Missing role ${title}`);
  return hit;
}

function typeField(selector: string, value: string) {
  const input = document.querySelector(selector);
  if (!(input instanceof HTMLInputElement)) throw new Error(`Missing input ${selector}`);
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

test("edit a role offline, reuse permissions, preserve custom issuers and show inherited members", async () => {
  const { model } = await mount();
  const { saveBadge, grantBadge } = model.commands;
  const issuer = { op: "all", of: [{ op: "atom", id: "city:curator" }] } satisfies CohortExpr;
  await unwrapOutcome(saveBadge.run({ slug: "host", title: "Host", permissions: ["Publish"] }));
  await unwrapOutcome(saveBadge.run({ slug: "editor", title: "Editor" }));
  await unwrapOutcome(saveBadge.run({ slug: "team", title: "Team", issuer, permissions: ["Old"] }));
  await unwrapOutcome(grantBadge.run({ badge: "editor", subject: COORD }));
  await unwrapOutcome(grantBadge.run({ badge: "team", subject: "did:zu:listener" }));
  await device.settle();
  device.tick(1000);
  await vi.waitFor(() => expect(card("Team")).toBeDefined());
  button("Edit", card("Team")).click();
  await vi.waitFor(() => expect(button("Host")).toBeDefined());
  button("Host").click();
  button("Editor").click();
  button("Old").click();
  button("Publish").click();
  typeField('input[aria-label="Permission name"]', "   Review   drafts   ");
  await vi.waitFor(() => expect(button("Add").disabled).toBe(false));
  button("Add").click();
  await vi.waitFor(() => expect(button("Review drafts").getAttribute("aria-pressed")).toBe("true"));
  button("Save").click();

  await vi.waitFor(() => expect(card("Team").textContent).toContain("2 members"));
  expect(card("Team").querySelectorAll(".rl-chip")).toHaveLength(2);
  expect(card("Team").querySelectorAll(".rl-chip-del")).toHaveLength(1);
  for (const name of card("Team").querySelectorAll(".rl-chip > span")) expect(name.textContent).toBeTruthy();
  expect(card("Editor").textContent).toContain("Team");
  expect(card("Editor").textContent).toContain("Review drafts");
  const team = model.sources.board.getSnapshot().cohorts?.badges.find((b) => b.slug === "team");
  expect(team?.issuer).toEqual(issuer);
  expect(team?.permissions).toEqual(["Publish", "Review drafts"]);
  expect(new Set(team?.includes)).toEqual(new Set(["host", "editor"]));

  button("Edit", card("Team")).click();
  await vi.waitFor(() => expect(button("Host").getAttribute("aria-pressed")).toBe("true"));
  for (const name of ["Editor", "Publish", "Review drafts"]) expect(button(name).getAttribute("aria-pressed")).toBe("true");
  button("Cancel").click();
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());

  button("Edit", card("Editor")).click();
  await vi.waitFor(() => expect(button("Host")).toBeDefined());
  expect([...document.querySelectorAll(".rl-pick-btn")].map((b) => b.textContent)).not.toContain("Team");
  button("Cancel").click();
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  button("Rules").click();
  await vi.waitFor(() => expect(button("New Rule")).toBeDefined());
  button("New Rule").click();
  await vi.waitFor(() => expect(button("Permission · Review drafts")).toBeDefined());
  button("Permission · Review drafts").click();
  await vi.waitFor(() => expect(document.querySelector(".rl-preview-head")?.textContent).toContain("2 matches"));
});

test("create a role, add two people and remove one offline", async () => {
  const { model } = await mount();
  button("New Role").click();
  await vi.waitFor(() => expect(button("Create")).toBeDefined());
  typeField(".rl-form input", "Hosts");
  typeField('input[aria-label="Permission name"]', "city:coordinator");
  await vi.waitFor(() => expect(button("Create").disabled).toBe(true));
  typeField('input[aria-label="Permission name"]', "发布活动");
  await vi.waitFor(() => expect(button("Create").disabled).toBe(false));
  button("Create").click();
  await vi.waitFor(() => expect(card("Hosts").textContent).toContain("发布活动"));

  for (const did of [COORD, "did:zu:listener"]) {
    const select = card("Hosts").querySelector("select");
    if (!select) throw new Error("Missing resident picker");
    select.value = did;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(button("Add Member").disabled).toBe(false));
    button("Add Member").click();
    await vi.waitFor(() => expect(model.sources.board.getSnapshot().cohorts?.badges[0]?.members).toContain(did));
  }
  await vi.waitFor(() => expect(card("Hosts").textContent).toContain("2 members"));
  device.tick(1000);
  button("×", card("Hosts")).click();
  await vi.waitFor(() => expect(card("Hosts").textContent).toContain("1 member"));
});

test("an existing rule can drop a permission when its role is unavailable offline", async () => {
  const { model, frame } = await mount();
  await unwrapOutcome(
    model.commands.saveCohort.run({
      title: "Studio",
      expr: {
        op: "all",
        of: [
          { op: "atom", id: "city:resident" },
          { op: "atom", id: "permission:Record" },
        ],
      },
    }),
  );
  await device.settle();
  frame.box.querySelectorAll<HTMLButtonElement>(".rl-tab")[1]?.click();
  await vi.waitFor(() => expect(card("Studio")).toBeDefined());
  button("Edit", card("Studio")).click();
  await vi.waitFor(() => expect(button("Permission · Record").getAttribute("aria-pressed")).toBe("true"));
  button("Permission · Record").click();
  await vi.waitFor(() => expect(document.querySelector(".rl-preview-head")?.textContent).toContain("3 matches"));
});

test("a coordinator can resolve a cycle formed by two offline edits", async () => {
  const { model } = await mount();
  for (const [key, child] of [
    ["stage", "sound"],
    ["sound", "stage"],
  ] as const) {
    device.seed(COORD, { type: "id/badge", key, to: CITY, at: 10, body: { title: key, includes: [child] } });
  }
  await device.settle();
  await vi.waitFor(() => expect(card("stage")).toBeDefined());
  button("Edit", card("stage")).click();
  await vi.waitFor(() => expect(button("Inactive · sound").getAttribute("aria-pressed")).toBe("true"));
  button("Inactive · sound").click();
  await vi.waitFor(() => expect(button("Inactive · sound").getAttribute("aria-pressed")).toBe("false"));
  button("Save").click();
  await vi.waitFor(() =>
    expect(model.sources.board.getSnapshot().cohorts?.badges.find((b) => b.slug === "stage")?.parents).toEqual(["sound"]),
  );
});
