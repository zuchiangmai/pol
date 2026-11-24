// @vitest-environment happy-dom
//
// Interface plugin & Logseq-style live folder sync tests for @pol/app-pod/client.

import { cell } from "@pol/app-kit";
import * as locale from "@pol/locale";
import { framed } from "@pol/page-testing";
import { UiService } from "@pol/ui";
import * as renderer from "@pol/ui/renderer";
import { ViewService } from "@pol/views";
import { concatAll, utf8 } from "@pol/zu";
import { Context } from "cordis";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { writePodCar } from "../src/archive.ts";
import * as podClient from "../src/client/index.ts";
import { POD_HOME, type PodModel, type PodSnapshot } from "../src/model.ts";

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

const SNAPSHOT: PodSnapshot = {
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
      spaces: [
        { space: "health", types: 1, items: 2, bytes: 128 },
        { space: "personal", types: 1, items: 1, bytes: 64 },
      ],
      totalTypes: 2,
      totalItems: 3,
      totalBytes: 192,
    },
    self: {
      slots: [
        {
          name: "apps",
          label: "跨设备应用与授权选择",
          key: "opaque1234",
          versions: 2,
          cipherBytes: 1024,
          paddedKiB: 1,
          preview: "1 座城 · 3 项应用选择",
          refused: undefined,
        },
      ],
      records: 2,
      cipherBytes: 1024,
    },
    public: {
      mine: 5,
      v02Mine: 1,
      others: 12,
      activePaths: 4,
      historyVersions: 2,
      removals: 0,
      bytes: 4096,
    },
  },
  domains: [
    {
      id: "record:pod/show",
      type: "pod/show",
      word: "播客",
      reach: "public",
      growth: "state",
      count: 1,
      versions: 1,
      blobs: 1,
      bytes: 512,
      latestAt: 1_795_000_000_000,
      orphaned: true,
      samples: [
        {
          id: "bafyreipodcast",
          key: "podcast",
          title: "清迈漫谈",
          at: 1_795_000_000_000,
          to: "did:zu:city1",
          pending: false,
          refused: undefined,
          removal: false,
          v02: false,
          blobCount: 1,
        },
      ],
    },
  ],
  media: {
    totalReferenced: 1,
    cachedCount: 1,
    missingCount: 0,
    cachedBytes: 256,
    pendingUpload: 0,
    items: [],
  },
  cities: [
    {
      did: "",
      name: "个人随身（不绑定城邦）",
      personal: true,
      shown: false,
      localOnly: false,
      count: 2,
      pending: 0,
      refused: 0,
    },
  ],
  timeline: [{ month: "2026-11", count: 6 }],
};

describe("@pol/app-pod/client UI and live local folder sync", () => {
  it("renders 3 privacy rings, switches tabs, connects a local directory via showDirectoryPicker, mirrors pod.car live, and unloads cleanly", async () => {
    // In-memory mock FileSystemDirectoryHandle (Logseq NFS style)
    const diskFiles = new Map<string, { bytes: Uint8Array; mtime: number }>();
    const makeDir = (prefix: string) => ({
      name: prefix || "MyZuPod",
      queryPermission: async () => "granted" as const,
      requestPermission: async () => "granted" as const,
      async getDirectoryHandle(seg: string) {
        return makeDir(prefix ? `${prefix}/${seg}` : seg);
      },
      async getFileHandle(fileName: string, opts?: { create?: boolean }) {
        const full = prefix ? `${prefix}/${fileName}` : fileName;
        if (!diskFiles.has(full) && !opts?.create) throw new Error("NotFoundError");
        return {
          name: fileName,
          async getFile() {
            const entry = diskFiles.get(full);
            if (!entry) throw new Error("NotFoundError");
            return {
              size: entry.bytes.length,
              lastModified: entry.mtime,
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
    });

    vi.stubGlobal(
      "showDirectoryPicker",
      vi.fn(async () => makeDir("")),
    );

    const podCell = cell<PodSnapshot>(SNAPSHOT);
    const importedBytes: Uint8Array[] = [];
    const carPayload = writePodCar({ by: SNAPSHOT.me, at: 1_795_000_000_000, records: [], blobs: [] });

    const fakeModel: PodModel = {
      sources: { pod: podCell },
      readHostSpace: async () => {},
      recoverFromHost: async () => ({ before: 5, after: 6 }),
      pinMissingFiles: async () => ({ fetched: 0, stillMissing: 0 }),
      exportCar: async () => [carPayload],
      exportReadable: async () => '{"format":"pol/pod-readable"}',
      buildMirrorFiles: async () => [
        { path: "pod.car", bytes: carPayload },
        { path: "pod-readable.json", bytes: utf8('{"format":"pol/pod-readable"}') },
        { path: "records/pod/show/podcast.json", bytes: utf8('{"title":"清迈漫谈"}') },
      ],
      importArchive: async (bytes) => {
        importedBytes.push(bytes);
        return {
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
        };
      },
      syncPortableToCity: async () => ({ queuedRecords: 2, queuedFiles: 0 }),
      clearLocalType: async () => 1,
      inspectRecord: async () => ({ cid: "bafyreipodcast" }),
      verifyAll: async () => ({ passed: 6, unchecked: 0, failed: [] }),
    };

    root = new Context();
    await root.plugin(ViewService, { open: [] });
    await root.plugin(renderer);
    await root.plugin(locale);
    await root.plugin(UiService);
    const frame = await framed(root, { city: SNAPSHOT.cityDid, label: SNAPSHOT.cityName });
    root.provide("model.pod", fakeModel);
    const clientFiber = await root.plugin(podClient);

    root.layout.go(POD_HOME);
    await vi.waitFor(() => {
      expect(frame.box.textContent).toContain("个人数据舱（Pod）");
      expect(frame.box.textContent).toContain("本机独享（ctx.data）");
      expect(frame.box.textContent).toContain("本人私密（me/box）");
      expect(frame.box.textContent).toContain("1 座城 · 3 项应用选择");
    });

    // Click "选择本地文件夹" to activate Logseq-style live directory mirroring!
    const pickBtn = [...frame.box.querySelectorAll("button")].find((b) => b.textContent === "选择本地文件夹");
    expect(pickBtn).toBeDefined();
    await act(async () => pickBtn!.click());

    await vi.waitFor(() => {
      expect(diskFiles.has("pod.car")).toBe(true);
      expect(diskFiles.has("records/pod/show/podcast.json")).toBe(true);
      expect(frame.box.textContent).toContain("已连接本地文件夹：MyZuPod");
    });

    // Switch to Domains tab and see orphaned data notice ("数据比应用持久")
    const domainsTab = [...frame.box.querySelectorAll("button")].find((b) => b.textContent?.startsWith("分类数据"));
    await act(async () => domainsTab!.click());
    await vi.waitFor(() => {
      expect(frame.box.textContent).toContain("播客");
      expect(frame.box.textContent).toContain("应用未安装或已停用，数据独立保存在 Pod 中");
    });

    // Simulate external disk update to `pod.car` (e.g. synced from another machine) and click "立即同步"
    diskFiles.set("pod.car", { bytes: concatAll([carPayload]), mtime: Date.now() + 10_000 });
    const syncNowBtn = [...frame.box.querySelectorAll("button")].find((b) => b.textContent === "立即同步");
    await act(async () => syncNowBtn!.click());
    await vi.waitFor(() => expect(importedBytes.length).toBeGreaterThanOrEqual(1));

    // Unloading the client fiber removes its route and main slot registration!
    await clientFiber.dispose();
    expect(root.layout.pages().some((p) => p.key === "app-pod")).toBe(false);
  });
});
