// @vitest-environment happy-dom

import { cell, checkUnit } from "@pol/app-kit";
import type { ProjectionSource, ProjectionState, Unit } from "@pol/app-kit/projection";
import type { HeldRecord } from "@pol/contract/records";
import * as locale from "@pol/locale";
import { applyLanguages, domain } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import { createPodFolderController } from "@pol/pod";
import * as renderer from "@pol/ui/renderer";
import { hookOf, standardKit } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import { bodyCid, type Header, recordCid, type ValueMap } from "@pol/zu";
import { Context } from "cordis";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { recordCountUnit } from "../src/client/count.ts";
import * as vaultClient from "../src/client/index.ts";
import { VaultRecords } from "../src/client/records.tsx";
import { vaultCommands } from "../src/commands.ts";
import type { VaultModel, VaultSnapshot } from "../src/model.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(async () => {
  await applyLanguages(["en"]);
});

let root: Context | undefined;
let drawn: Root | undefined;
afterEach(async () => {
  if (drawn) act(() => drawn?.unmount());
  drawn = undefined;
  await root?.fiber.dispose();
  root = undefined;
  document.body.replaceChildren();
});

const EMPTY: VaultSnapshot = {
  settled: false,
  revision: 0,
  me: "",
  seals: false,
  cityDid: "",
  cityName: "",
  hostOrigin: "",
  hostSpace: undefined,
  rings: {
    device: { spaces: [], totalTypes: 0, totalItems: 0, totalBytes: 0 },
    self: { slots: [], records: 0, cipherBytes: 0 },
    public: { mine: 0, v02Mine: 0, others: 0, activePaths: 0, historyVersions: 0, removals: 0, bytes: 0 },
  },
  domains: [],
  groups: [],
  entries: [],
  knownRecordCids: [],
  media: { totalReferenced: 0, cachedCount: 0, missingCount: 0, cachedBytes: 0, pendingUpload: 0, items: [] },
  cities: [],
  timeline: [],
  tables: [],
};

function mk(by: string, type: string, key: string, at: number, body: ValueMap = { n: at }): HeldRecord {
  const header: Header = {
    $type: "record",
    v: 1,
    by,
    type,
    key,
    at,
    prev: [],
    body: bodyCid(body),
    pub: "zpub",
    sig: new Uint8Array(64),
  };
  return { cid: recordCid(header), header, body };
}

test("the count is every record this device holds, once each, whatever order they come in", () => {
  const unit = recordCountUnit();
  const notes = [mk("did:zu:ada", "tape/note", "a", 1), mk("did:zu:ada", "tape/note", "a", 2), mk("did:zu:bo", "ev/event", "e", 3)];
  expect(checkUnit(unit, notes)).toBe(3);
  const state = notes.reduce((s, r) => unit.apply(s, r), unit.init());
  const gone = unit.retract?.(state, { by: "did:zu:ada", type: "tape/note", key: "a" });
  expect(gone === undefined ? undefined : unit.view(gone)).toBe(1);
  expect(unit.retract?.(state, { by: "did:zu:cy", type: "tape/note", key: "a" })).toBe(state);
});

function draw(count: number | undefined): HTMLElement {
  const box = document.createElement("div");
  document.body.append(box);
  drawn = createRoot(box);
  act(() =>
    drawn?.render(
      <VaultRecords
        {...standardKit()}
        size="small"
        mark={{ icon: "p-pithos", ground: "p-pithos" }}
        name="Data Vault"
        useCount={hookOf(cell(count))}
        t={domain("pol-vault")}
      />,
    ),
  );
  return box;
}

test("the widget leads to the vault and says how many records this device keeps", () => {
  const box = draw(1284);
  expect(box.querySelector(".dc-head-title")?.textContent).toBe("Data Vault");
  expect(box.querySelector(".dc-head-name")?.getAttribute("href")).toBe("/settings/vault");
  expect(box.querySelector(".vault-w")?.getAttribute("href")).toBe("/settings/vault");
  expect(box.querySelector(".vault-w-count b")?.textContent).toBe("1,284");
  expect(box.querySelector(".vault-w-count span")?.textContent).toBe("records");
  expect(box.querySelector(".vault-w-where")?.textContent).toBe("Kept on this device");
});

test("before the device has counted, the widget is the way in without a number", () => {
  const box = draw(undefined);
  expect(box.querySelector(".vault-w-count")).toBeNull();
  expect(box.querySelector(".vault-w-where")?.textContent).toBe("Kept on this device");
});

type RecordsFaceSeen = {
  readonly widget: { readonly shape: string; readonly page?: string };
  readonly hooks: { readonly count: { getSnapshot(): number | undefined } };
};

const recordsPlace = (ctx: Context) => ctx.slots.entriesOfSlot("desk.widget").find((entry) => entry.options.id === "vault/records");

function counting(): {
  readonly register: <S, V>(unit: Unit<S, V>) => ProjectionSource<V>;
  readonly units: string[];
  readonly done: () => void;
} {
  const units: string[] = [];
  const value = cell(0);
  const status = cell<ProjectionState>({ ready: false });
  return {
    units,
    done: () => {
      value.set(42);
      status.set({ ready: true });
    },
    register<S, V>(unit: Unit<S, V>): ProjectionSource<V> {
      units.push(unit.key);
      const read = (): V =>
        unit.view(
          Array.from({ length: value.getSnapshot() }).reduce<S>(
            (s, _, i) => unit.apply(s, mk("did:zu:ada", "t/x", `${i}`, i)),
            unit.init(),
          ),
        );
      return {
        getSnapshot: read,
        subscribe: value.subscribe,
        status,
        settled: async () => read(),
        dispose: () => void units.splice(units.indexOf(unit.key), 1),
      };
    },
  };
}

test("its widget goes into the home's desk.widget place with the count once the device has it, and leaves with the vault", async () => {
  root = new Context();
  await root.use(ViewService, { open: [] });
  await root.use(renderer);
  await root.use(locale);
  await framed(root);
  root.slots.register(
    { name: "main", key: "shell.home", children: { "desk.widget": { kind: "list", scope: "root" } }, inject: () => ({}) },
    ({ renderSlot }) =>
      renderSlot(
        "desk.widget",
        { size: "small", mark: { icon: "p-pithos", ground: "p-pithos" }, name: "Data Vault" },
        { only: "vault/records" },
      ),
  );
  const projections = counting();
  root.provide("projections", projections);
  const no = (): Promise<never> => Promise.reject(new Error("not here"));
  const emptyCell = cell(EMPTY);
  const folder = createPodFolderController({
    source: { getSnapshot: () => ({ revision: 0, me: "", knownRecordCids: [], localMediaCids: [] }), subscribe: () => () => {} },
    buildMirrorFiles: no,
    importDiskBlocks: no,
    importLegacyArchive: no,
  });
  const ops = {
    snapshot: () => emptyCell.getSnapshot(),
    folderSnapshot: () => folder.source.getSnapshot(),
    readHostSpace: no,
    recoverFromHost: no,
    pinMissingFiles: no,
    exportCar: no,
    exportReadable: no,
    previewArchive: no,
    importArchive: no,
    syncPortableToCity: no,
    clearLocalType: no,
    clearCityCache: no,
    inspectRecord: no,
    inspectEntry: no,
    verifyAll: no,
    rotateKey: no,
    connectFolder: no,
    reconnectFolder: no,
    syncFolderNow: no,
    disconnectFolder: no,
  };
  const model: VaultModel = {
    sources: { vault: emptyCell, folder: folder.source },
    commands: vaultCommands(ops),
    ...ops,
    buildMirrorFiles: no,
    importDiskBlocks: no,
  };
  const app = root.use({
    name: "app-vault",
    apply: (ctx: Context) => {
      ctx.provide("model.vault", model);
    },
  });
  await app;
  await root.use(vaultClient);
  const ctx = root;
  await vi.waitFor(() => expect(recordsPlace(ctx)).toBeDefined());
  const entry = recordsPlace(ctx);
  const label = entry?.options.label;
  expect(typeof label === "function" ? label() : label).toBe("Data Vault");
  const face = entry?.inject?.() as RecordsFaceSeen;
  expect(face.widget).toMatchObject({ shape: "small" });
  expect(face.widget.page).toBeUndefined();
  expect(projections.units.filter((key) => key.startsWith("app-vault"))).toEqual(["app-vault.count"]);
  expect(face.hooks.count.getSnapshot()).toBeUndefined();
  projections.done();
  expect(face.hooks.count.getSnapshot()).toBe(42);

  await app.dispose();
  await vi.waitFor(() => expect(recordsPlace(ctx)).toBeUndefined());
  expect(projections.units.filter((key) => key.startsWith("app-vault"))).toEqual([]);
});
