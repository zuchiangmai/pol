// @vitest-environment happy-dom

import { cell, foldCohorts } from "@pol/app-kit";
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
import { roleCommands } from "../src/commands.ts";
import type { RoleBoard, RoleModel } from "../src/model.ts";

const CITY = "did:zu:city-role-ui";
const COORD = "did:zu:coord-role-ui";

let root: Context;
afterEach(async () => {
  await root.fiber.dispose();
  document.body.replaceChildren();
});

interface AnyPlace {
  register(options: object, component: unknown): () => void;
  entriesOfSlot(name: string): readonly { readonly options: { readonly id?: string } }[];
}

const EmptyPage = (): null => null;

test("role client mounts into main and embassy.roles, renders tabs cleanly, and tears down on unload", async () => {
  await applyLanguages(["en"]);
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  await root.use(client);

  const city = {
    did: CITY,
    label: "测试城邦",
    me: COORD,
    resident: true,
    roles: ["coordinator" as const],
    loaded: true,
    holders: { coordinator: [COORD], curator: [], inviter: [] },
    residents: [COORD],
  };
  const board = cell<RoleBoard>({
    loaded: true,
    city: { id: CITY, name: "测试城邦", closed: false },
    me: COORD,
    now: Date.UTC(2026, 11, 3, 10, 0),
    canManage: true,
    canIssueAny: true,
    residents: [COORD],
    cohorts: foldCohorts(city, {}),
  });

  const saveBadge = async () => "audio";
  const removeBadge = async () => undefined;
  const grantBadge = async () => undefined;
  const revokeBadge = async () => undefined;
  const saveCohort = async () => "podcasters";
  const removeCohort = async () => undefined;
  const commands = roleCommands({
    readBoard: async () => board.getSnapshot(),
    saveBadge,
    removeBadge,
    grantBadge,
    revokeBadge,
    saveCohort,
    removeCohort,
  });

  const model: RoleModel = {
    sources: { board },
    commands,
    saveBadge,
    removeBadge,
    grantBadge,
    revokeBadge,
    saveCohort,
    removeCohort,
  };

  const app = root.use(guarded({ apply: (c: Context) => void c.provide("model.role", model) }, "role"));
  await app;
  await vi.waitFor(() => expect(hasMainEntry(root, "role")).toBe(true));

  frame.open("role");
  await vi.waitFor(() => expect(frame.box.querySelector(".rl-frame")).not.toBeNull());
  expect(frame.box.querySelectorAll(".rl-tab").length).toBe(2);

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
