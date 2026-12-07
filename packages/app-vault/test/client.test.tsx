// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import { createPodFolderController } from "@pol/pod";
import * as renderer from "@pol/ui/renderer";
import { ViewService } from "@pol/views";
import { encode, utf8 } from "@pol/zu";
import { Context } from "cordis";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as vaultClient from "../src/client/index.ts";
import { vaultCommands } from "../src/commands.ts";
import { VAULT_HOME, type VaultDiskInput, type VaultModel, type VaultSnapshot } from "../src/model.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("pol.langs", JSON.stringify(["zh-Hans"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Context | undefined;
afterEach(async () => {
  vi.unstubAllGlobals();
  await root?.fiber.dispose();
  root = undefined;
  document.body.replaceChildren();
});

const SNAPSHOT: VaultSnapshot = {
  settled: true,
  revision: 1,
  me: "did:zu:ewvi7nxzyoun6zhxrhs64oiz",
  seals: true,
  cityDid: "did:zu:city1",
  cityName: "清迈",
  hostOrigin: "https://polis.exe.xyz",
  hostSpace: { city: "清迈", host: "https://polis.exe.xyz", used: 2048, quota: 209_715_200 },
  rings: {
    device: {
      spaces: [{ space: "personal", types: 1, items: 1, bytes: 128 }],
      totalTypes: 1,
      totalItems: 1,
      totalBytes: 128,
    },
    self: {
      slots: [
        {
          name: "apps",
          label: "已装应用",
          key: "opaque1234",
          versions: 1,
          cipherBytes: 512,
          paddedKiB: 1,
          preview: "1 座城 · 3 项应用选择",
          refused: undefined,
        },
      ],
      records: 1,
      cipherBytes: 512,
    },
    public: {
      mine: 2,
      v02Mine: 0,
      others: 0,
      activePaths: 2,
      historyVersions: 0,
      removals: 0,
      bytes: 2048,
    },
  },
  domains: [
    {
      id: "record:tape/note",
      type: "tape/note",
      word: "录制",
      reach: "public",
      growth: "state",
      count: 1,
      versions: 1,
      blobs: 1,
      bytes: 1024,
      latestAt: 1_795_000_000_000,
      orphaned: true,
      samples: [],
    },
  ],
  groups: [
    { id: "app:garden", name: "园地", icon: "doc", count: 1, bytes: 1024, badge: "" },
    { id: "type:tape", name: "录制", icon: "mic", count: 1, bytes: 1024, badge: "uninstalled" },
    { id: "space:personal", name: "本地数据", icon: "layers", count: 1, bytes: 128, badge: "device" },
    { id: "self:box", name: "应用与设置", icon: "key", count: 1, bytes: 512, badge: "encrypted" },
  ],
  entries: [
    {
      id: "rec:bafyreigarden1",
      groupId: "app:garden",
      cityDid: "did:zu:city1",
      title: "山脚驻地手记",
      sub: "小院晨光 · 1 张图片",
      at: 1_795_000_010_000,
      bytes: 1024,
      pending: false,
      badge: "",
    },
    {
      id: "rec:bafyreitape04",
      groupId: "type:tape",
      cityDid: "did:zu:city2",
      title: "炉边对谈 #04",
      sub: "1 段音频",
      at: 1_795_000_000_000,
      bytes: 1024,
      pending: false,
      badge: "foreign",
      foreignCityName: "黑山",
    },
    {
      id: "data:personal:local%2Fhistory:h1",
      groupId: "space:personal",
      cityDid: "",
      title: "驻地读书笔记草稿",
      sub: "slide.pdf · size 1024",
      at: 1_794_990_000_000,
      bytes: 128,
      pending: false,
      badge: "device",
    },
    {
      id: "box:opaque1234",
      groupId: "self:box",
      cityDid: "",
      title: "已装应用",
      sub: "1 座城 · 3 项应用选择",
      at: 1_794_980_000_000,
      bytes: 512,
      pending: false,
      badge: "encrypted",
    },
  ],
  knownRecordCids: ["bafyreigarden1", "bafyreitape04"],
  media: {
    totalReferenced: 1,
    cachedCount: 1,
    missingCount: 0,
    cachedBytes: 256,
    pendingUpload: 0,
    items: [
      {
        cid: "bafkreiaudio04",
        mime: "audio/mp4",
        size: 256,
        local: true,
        state: "sent",
        recordId: "bafyreitape04",
        recordType: "tape/note",
        word: "录制",
        at: 1_795_000_000_000,
      },
    ],
  },
  cities: [
    { did: "did:zu:city1", name: "清迈", personal: false, shown: true, localOnly: false, count: 1, pending: 0, refused: 0 },
    {
      did: "did:zu:city2",
      name: "黑山",
      personal: false,
      shown: false,
      localOnly: true,
      count: 1,
      cachedOthers: 3,
      pending: 0,
      refused: 0,
    },
  ],
  timeline: [{ month: "2026-11", count: 2 }],
  tables: [],
};

describe("@pol/app-vault/client minimalist UI and DID-rooted disk sync", () => {
  it("renders exception-only items, filters categories, mirrors <did_zu_...>/.zu/ to disk, imports external blocks, and unloads cleanly", async () => {
    const diskFiles = new Map<string, { bytes: Uint8Array; mtime: number }>();

    const makeDir = (prefix: string) => ({
      kind: "directory" as const,
      name: prefix.split("/").pop() || "SyncRoot",
      queryPermission: async () => "granted" as const,
      requestPermission: async () => "granted" as const,
      async getDirectoryHandle(seg: string, opts?: { create?: boolean }) {
        const sub = prefix ? `${prefix}/${seg}` : seg;
        const exists = [...diskFiles.keys()].some((k) => k.startsWith(`${sub}/`));
        if (!exists && !opts?.create) throw new Error("NotFoundError");
        return makeDir(sub);
      },
      async getFileHandle(fileName: string, opts?: { create?: boolean }) {
        const full = prefix ? `${prefix}/${fileName}` : fileName;
        if (!diskFiles.has(full) && !opts?.create) throw new Error("NotFoundError");
        return {
          kind: "file" as const,
          name: fileName,
          async getFile() {
            const entry = diskFiles.get(full);
            if (!entry) throw new Error("NotFoundError");
            return {
              size: entry.bytes.length,
              lastModified: entry.mtime,
              text: async () => new TextDecoder().decode(entry.bytes),
              arrayBuffer: async () => entry.bytes.slice().buffer,
            } as unknown as File;
          },
          async createWritable() {
            let staged = new Uint8Array(0);
            return {
              async write(data: Uint8Array) {
                staged = data.slice();
              },
              async close() {
                diskFiles.set(full, { bytes: staged, mtime: Date.now() });
              },
            };
          },
        };
      },
      async *values() {
        const prefixSlash = prefix ? `${prefix}/` : "";
        const seen = new Set<string>();
        for (const [k, entry] of diskFiles.entries()) {
          if (!k.startsWith(prefixSlash)) continue;
          const rest = k.slice(prefixSlash.length);
          if (rest.includes("/")) continue;
          if (seen.has(rest)) continue;
          seen.add(rest);
          yield {
            kind: "file" as const,
            name: rest,
            getFile: async () =>
              ({
                size: entry.bytes.length,
                lastModified: entry.mtime,
                text: async () => new TextDecoder().decode(entry.bytes),
                arrayBuffer: async () => entry.bytes.slice().buffer,
              }) as unknown as File,
            createWritable: async () => ({ write: async () => {}, close: async () => {} }),
          };
        }
      },
    });

    vi.stubGlobal(
      "showDirectoryPicker",
      vi.fn(async () => makeDir("")),
    );

    const vaultCell = cell<VaultSnapshot>(SNAPSHOT);
    const diskImports: VaultDiskInput[] = [];
    const clearedCities: string[] = [];

    const readHostSpace = async () => {};
    const recoverFromHost = async () => ({ before: 2, after: 2 });
    const pinMissingFiles = async () => ({ fetched: 0, stillMissing: 0 });
    const clearCityCache = async (cityDid: string) => {
      clearedCities.push(cityDid);
      return 3;
    };
    const exportCar = async () => [utf8("car")];
    const exportReadable = async () => '{"format":"pol/vault-readable"}';
    const buildMirrorFiles = async () => [
      { path: "did.json", bytes: utf8('{"did":"did:zu:ewvi7nxzyoun6zhxrhs64oiz"}'), immutable: false },
      { path: "tape/note/note1.json", bytes: utf8('{"title":"炉边对谈 #04"}'), immutable: false },
      { path: ".zu/headers/bafyreigarden1.cbor", bytes: encode({ ok: 1 }), immutable: true },
      { path: ".zu/local/personal.seal", bytes: encode({ mode: "self", boxes: [] }), immutable: false },
    ];
    const previewArchive = async () => ({ totalItems: 4, syncCount: 2, localOnlyCount: 2, cityName: "清迈", needsPassphrase: false });
    const importArchive = async () => ({
      format: "car" as const,
      recordsKept: 0,
      recordsHeld: 0,
      blobsKept: 0,
      blobsHeld: 0,
      localItemsRestored: 0,
      syncedRecords: 0,
      localOnlyRecords: 0,
      needsPassphrase: false,
      refused: [],
    });
    const importDiskBlocks = async (input: VaultDiskInput) => {
      diskImports.push(input);
      return {
        format: "disk" as const,
        recordsKept: input.headers.length,
        recordsHeld: 0,
        blobsKept: 0,
        blobsHeld: 0,
        localItemsRestored: 0,
        syncedRecords: input.headers.length,
        localOnlyRecords: 0,
        needsPassphrase: false,
        refused: [],
      };
    };
    const syncPortableToCity = async () => ({ queuedRecords: 1, queuedFiles: 0 });
    const clearLocalType = async () => 1;
    const inspectRecord = async () => ({ cid: "bafyreigarden1" });
    const inspectEntry = async (id: string) => ({
      id,
      ref: "bafyreigarden1",
      title: "山脚驻地手记",
      at: 1_795_000_010_000,
      bytes: 1024,
      rows: [{ label: "标题", value: "山脚驻地手记" }],
      json: '{"title":"山脚驻地手记"}',
    });
    const verifyAll = async () => ({ passed: 2, unchecked: 0, failed: [] });
    const rotateKey = async () => ({ currentKv: 2, versions: 2 });

    const folder = createPodFolderController({
      source: {
        getSnapshot: () => ({
          revision: vaultCell.getSnapshot().revision,
          me: vaultCell.getSnapshot().me,
          knownRecordCids: vaultCell.getSnapshot().knownRecordCids,
          localMediaCids: vaultCell
            .getSnapshot()
            .media.items.filter((m) => m.local)
            .map((m) => m.cid),
        }),
        subscribe: (listener) => vaultCell.subscribe(listener),
      },
      buildMirrorFiles,
      importDiskBlocks,
      importLegacyArchive: () => importArchive(),
    });
    const connectFolder = () => folder.connect();
    const reconnectFolder = () => folder.reconnect();
    const syncFolderNow = () => folder.syncNow();
    const disconnectFolder = () => folder.disconnect();

    const fakeModel: VaultModel = {
      sources: { vault: vaultCell, folder: folder.source },
      commands: vaultCommands({
        snapshot: () => vaultCell.getSnapshot(),
        folderSnapshot: () => folder.source.getSnapshot(),
        readHostSpace,
        recoverFromHost,
        pinMissingFiles,
        exportCar,
        exportReadable,
        previewArchive,
        importArchive,
        syncPortableToCity,
        clearLocalType,
        clearCityCache,
        inspectRecord,
        inspectEntry,
        verifyAll,
        rotateKey,
        connectFolder,
        reconnectFolder,
        syncFolderNow,
        disconnectFolder,
      }),
      readHostSpace,
      recoverFromHost,
      pinMissingFiles,
      clearCityCache,
      exportCar,
      exportReadable,
      buildMirrorFiles,
      previewArchive,
      importArchive,
      importDiskBlocks,
      syncPortableToCity,
      clearLocalType,
      inspectRecord,
      inspectEntry,
      verifyAll,
      rotateKey,
      connectFolder,
      reconnectFolder,
      syncFolderNow,
      disconnectFolder,
    };

    root = new Context();
    await root.use(ViewService, { open: [] });
    await root.use(renderer);
    await root.use(locale);
    const frame = await framed(root, { city: SNAPSHOT.cityDid, label: SNAPSHOT.cityName });
    const slots = root.slots;
    slots.inject("main", () =>
      slots.register(
        { name: "main", key: "test-hall", children: { "hall.section": { kind: "list", scope: "root" } } as const, inject: () => ({}) },
        ({ renderSlot }) => (
          <nav className="hl-nav">
            {renderSlot("hall.section", { section: "me", place: "nav", home: "/settings/hall" })}
            <div className="hl-pane">{renderSlot("hall.section", { section: "vault", place: "pane", home: "/settings/hall" })}</div>
          </nav>
        ),
      ),
    );
    root.layout.page({
      key: "test-hall",
      exact: ["/settings"],
      title: () => "设置",
      draws: () => [{ key: "test-hall", sub: "" }],
    });
    root.provide("model.vault", fakeModel);
    const clientFiber = root.use(vaultClient);
    await clientFiber;
    expect(slots.entriesOfSlot("hall.section").some((e) => e.options.id === "vault")).toBe(true);

    root.layout.go("/settings");
    await vi.waitFor(() => {
      const link = frame.box.querySelector<HTMLAnchorElement>('.hl-nav a.hl-item[href="/settings/vault"]');
      expect(link).not.toBeNull();
      expect(link?.textContent).toContain("数据舱");
      expect(link?.textContent).toContain("4 项");
      expect(frame.box.querySelector(".hl-pane")?.textContent).toBe("");
    });

    root.layout.go("/vault");
    await vi.waitFor(() => {
      expect(root?.layout.panelInfo.getSnapshot().path).toBe(VAULT_HOME);
      expect(frame.box.textContent).toContain("4 项");
    });

    root.layout.go("/vault/entries");
    await vi.waitFor(() => {
      expect(root?.layout.panelInfo.getSnapshot().path).toBe(`${VAULT_HOME}/entries`);
    });

    root.layout.go(VAULT_HOME);
    await vi.waitFor(() => {
      expect(frame.box.textContent).toContain("4 项");
      expect(frame.box.textContent).toContain("山脚驻地手记");
      expect(frame.box.textContent).toContain("黑山 · 仅此设备");
      expect(frame.box.textContent).toContain("本机磁盘");
      expect(frame.box.textContent).not.toContain("文件夹：");
    });

    const cityNav = [...frame.box.querySelectorAll<HTMLButtonElement>("button.vault-side-item")].find((b) =>
      b.textContent?.includes("黑山"),
    );
    await act(async () => cityNav?.click());
    await vi.waitFor(() => {
      expect(frame.box.textContent).toContain("含 3 条他人公开记录缓存");
    });
    const clearCacheBtn = [...frame.box.querySelectorAll<HTMLButtonElement>("button.vault-inline-act")].find(
      (b) => b.textContent === "清理缓存",
    );
    expect(clearCacheBtn).toBeDefined();
    await act(async () => clearCacheBtn?.click());
    expect(clearedCities).toEqual(["did:zu:city2"]);

    const localNav = [...frame.box.querySelectorAll("button")].find((b) => b.textContent?.includes("本地数据"));
    await act(async () => localNav?.click());
    await vi.waitFor(() => {
      expect(frame.box.textContent).toContain("驻地读书笔记草稿");
      expect(frame.box.textContent).not.toContain("山脚驻地手记");
    });

    const entryRow = [...frame.box.querySelectorAll<HTMLButtonElement>("button.vault-row-btn")].find((b) =>
      b.textContent?.includes("驻地读书笔记草稿"),
    );
    await act(async () => entryRow?.click());
    await vi.waitFor(() => {
      const copyBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "复制");
      if (!copyBtn) throw new Error("missing inspect copy button");
    });
    expect([...document.body.querySelectorAll<HTMLButtonElement>("button")].some((b) => b.textContent === "送往发布台")).toBe(false);
    const closeBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "关闭");
    await act(async () => closeBtn?.click());

    const diskBtn = [...frame.box.querySelectorAll("button")].find((b) => b.textContent?.includes("本机磁盘"));
    expect(diskBtn).toBeDefined();
    await act(async () => diskBtn?.click());

    const chooseDiskBtn = await vi.waitFor(() => {
      const btn = [...document.body.querySelectorAll("button")].find((b) => b.textContent === "选择磁盘位置");
      if (!btn) throw new Error("missing choose disk button");
      return btn;
    });
    await act(async () => chooseDiskBtn.click());

    const didPrefix = "did_zu_ewvi7nxzyoun6zhxrhs64oiz";
    await vi.waitFor(() => {
      expect(diskFiles.has(`${didPrefix}/did.json`)).toBe(true);
      expect(diskFiles.has(`${didPrefix}/tape/note/note1.json`)).toBe(true);
      expect(diskFiles.has(`${didPrefix}/.zu/headers/bafyreigarden1.cbor`)).toBe(true);
      expect(diskFiles.has(`${didPrefix}/.zu/local/personal.seal`)).toBe(true);
    });

    diskFiles.set(`${didPrefix}/.zu/headers/bafyreiexternal99.cbor`, { bytes: encode({ ext: 99 }), mtime: Date.now() + 5_000 });
    await act(async () => diskBtn?.click());
    const syncNowBtn = await vi.waitFor(() => {
      const btn = [...document.body.querySelectorAll("button")].find((b) => b.textContent === "立即同步");
      if (!btn) throw new Error("missing sync now button");
      return btn;
    });
    await act(async () => syncNowBtn.click());
    await vi.waitFor(() => {
      expect(diskImports.length).toBe(1);
      expect(diskImports[0]?.headers.length).toBe(1);
    });

    await clientFiber.dispose();
    expect(root.layout.pages().some((p) => p.key === "app-vault")).toBe(false);
    expect(root.slots.entriesOfSlot("hall.section").some((e) => e.options.id === "vault")).toBe(false);
  });

  it("translates Workshop sidebar group and City entry subtitle in English mode", async () => {
    await applyLanguages(["en"]);
    root = new Context();
    await root.use(ViewService, { open: [] });
    await root.use(renderer);
    await root.use(locale);
    const frame = await framed(root, { city: SNAPSHOT.cityDid, label: SNAPSHOT.cityName });

    const enSnap: VaultSnapshot = {
      ...SNAPSHOT,
      groups: [
        { id: "app:workshop", name: "工坊", icon: "layers", count: 1, bytes: 200, badge: "" },
        { id: "sys:city", name: "城邦治理", icon: "layers", count: 2, bytes: 340, badge: "" },
      ],
      entries: [
        {
          id: "rec:city-1",
          groupId: "sys:city",
          cityDid: "did:zu:city1",
          title: "Zuzalu Chiangmai",
          sub: "城",
          at: Date.UTC(2026, 10, 20, 8, 0),
          bytes: 180,
          pending: false,
          badge: "",
        },
        {
          id: "rec:city-2",
          groupId: "sys:city",
          cityDid: "did:zu:city1",
          title: "Joined city",
          sub: "城 · did:zu:alice",
          at: Date.UTC(2026, 10, 20, 7, 0),
          bytes: 160,
          pending: false,
          badge: "",
        },
      ],
    };

    const enCell = cell(enSnap);
    const enFolder = createPodFolderController({
      source: {
        getSnapshot: () => ({ revision: 1, me: enSnap.me, knownRecordCids: [], localMediaCids: [] }),
        subscribe: () => () => {},
      },
      buildMirrorFiles: async () => [],
      importDiskBlocks: async () => ({
        format: "disk",
        recordsKept: 0,
        recordsHeld: 0,
        blobsKept: 0,
        blobsHeld: 0,
        localItemsRestored: 0,
        syncedRecords: 0,
        localOnlyRecords: 0,
        needsPassphrase: false,
        refused: [],
      }),
      importLegacyArchive: async () => ({
        format: "car",
        recordsKept: 0,
        recordsHeld: 0,
        blobsKept: 0,
        blobsHeld: 0,
        localItemsRestored: 0,
        syncedRecords: 0,
        localOnlyRecords: 0,
        needsPassphrase: false,
        refused: [],
      }),
    });
    const enOps = {
      snapshot: () => enCell.getSnapshot(),
      folderSnapshot: () => enFolder.source.getSnapshot(),
      readHostSpace: async () => {},
      recoverFromHost: async () => ({ before: 0, after: 0 }),
      pinMissingFiles: async () => ({ fetched: 0, stillMissing: 0 }),
      clearCityCache: async () => 0,
      exportCar: async () => [],
      exportReadable: async () => "{}",
      previewArchive: async () => ({ totalItems: 0, syncCount: 0, localOnlyCount: 0, cityName: "", needsPassphrase: false }),
      importArchive: async () => ({
        format: "car" as const,
        recordsKept: 0,
        recordsHeld: 0,
        blobsKept: 0,
        blobsHeld: 0,
        localItemsRestored: 0,
        syncedRecords: 0,
        localOnlyRecords: 0,
        needsPassphrase: false,
        refused: [],
      }),
      syncPortableToCity: async () => ({ queuedRecords: 0, queuedFiles: 0 }),
      clearLocalType: async () => 0,
      inspectRecord: async () => undefined,
      inspectEntry: async () => undefined,
      verifyAll: async () => ({ passed: 0, unchecked: 0, failed: [] }),
      rotateKey: async () => ({ currentKv: 2, versions: 2 }),
      connectFolder: () => enFolder.connect(),
      reconnectFolder: () => enFolder.reconnect(),
      syncFolderNow: () => enFolder.syncNow(),
      disconnectFolder: () => enFolder.disconnect(),
    };
    const model: VaultModel = {
      sources: { vault: enCell, folder: enFolder.source },
      commands: vaultCommands(enOps),
      ...enOps,
      buildMirrorFiles: async () => [],
      importDiskBlocks: async () => ({
        format: "disk",
        recordsKept: 0,
        recordsHeld: 0,
        blobsKept: 0,
        blobsHeld: 0,
        localItemsRestored: 0,
        syncedRecords: 0,
        localOnlyRecords: 0,
        needsPassphrase: false,
        refused: [],
      }),
    };

    root.provide("model.vault", model);
    await root.use(vaultClient);
    root.layout.go(VAULT_HOME);

    await vi.waitFor(() => {
      const sideText = frame.box.querySelector(".vault-side")?.textContent ?? "";
      expect(sideText).toContain("Workshop");
      expect(sideText).toContain("City Governance");
      expect(sideText).not.toContain("工坊");
      const subs = [...frame.box.querySelectorAll(".vault-row-sub")].map((el) => el.textContent);
      expect(subs).toContain("City");
      expect(subs).toContain("City · did:zu:alice");
      expect(subs.join(" ")).not.toMatch(/[㐀-鿿]/);
    });

    await applyLanguages(["zh-Hans"]);
  });
});
