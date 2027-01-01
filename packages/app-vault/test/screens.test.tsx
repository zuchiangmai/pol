// @vitest-environment happy-dom

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { VaultProps } from "../src/client/nav.tsx";
import type { VaultSnapshot } from "../src/model.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("pol.langs", JSON.stringify(["zh-Hans"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { VaultPage } = await import("../src/client/page.tsx");

const DIR = join(import.meta.dirname, "screens");
const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;

const SNAP: VaultSnapshot = {
  settled: true,
  revision: 1,
  me: "did:zu:ewvi7nxzyoun6zhxrhs64oiz",
  seals: true,
  cityDid: "did:zu:city1",
  cityName: "清迈",
  hostOrigin: "https://polis.exe.xyz",
  hostSpace: { city: "清迈", host: "https://polis.exe.xyz", used: 4096, quota: 209_715_200 },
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
          key: "slotkey1",
          versions: 1,
          cipherBytes: 512,
          paddedKiB: 1,
          preview: "1 座城 · 2 项应用选择",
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
      id: "record:garden/page",
      type: "garden/page",
      word: "园地",
      reach: "public",
      growth: "state",
      count: 1,
      versions: 1,
      blobs: 1,
      bytes: 1024,
      latestAt: 1_795_000_000_000,
      orphaned: false,
      samples: [],
    },
  ],
  groups: [
    { id: "sys:identity", name: "身份与名片", icon: "user", count: 1, bytes: 256, badge: "" },
    { id: "self:box", name: "账号与偏好", icon: "key", count: 1, bytes: 512, badge: "encrypted" },
    { id: "app:garden", name: "园地", icon: "doc", count: 1, bytes: 1024, badge: "" },
    { id: "space:personal", name: "本地数据", icon: "layers", count: 1, bytes: 128, badge: "device" },
    { id: "type:tape", name: "录制", icon: "mic", count: 1, bytes: 1024, badge: "uninstalled" },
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
      id: "box:slotkey1",
      groupId: "self:box",
      cityDid: "",
      title: "已装应用",
      sub: "1 座城 · 2 项应用选择",
      at: 1_794_980_000_000,
      bytes: 512,
      pending: false,
      badge: "encrypted",
    },
  ],
  knownRecordCids: ["bafyreigarden1", "bafyreitape04"],
  media: {
    totalReferenced: 2,
    cachedCount: 1,
    missingCount: 1,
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
      {
        cid: "bafkreiposter01",
        mime: "image/png",
        size: 512,
        local: false,
        state: "absent",
        recordId: "bafyreigarden1",
        recordType: "garden/page",
        word: "园地",
        at: 1_794_900_000_000,
      },
    ],
  },
  cities: [
    { did: "did:zu:city1", name: "清迈", personal: false, shown: true, localOnly: false, count: 1, pending: 0, refused: 0 },
    { did: "did:zu:city2", name: "黑山", personal: false, shown: false, localOnly: true, count: 1, pending: 0, refused: 0 },
  ],
  timeline: [{ month: "2026-11", count: 2 }],
  tables: [],
};

const SCREEN_NOW = Math.max(...SNAP.entries.map((entry) => entry.at), ...SNAP.media.items.map((item) => item.at));

let mounted: Root | undefined;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: SCREEN_NOW });
});
afterEach(async () => {
  await act(async () => mounted?.unmount());
  mounted = undefined;
  document.body.replaceChildren();
  vi.useRealTimers();
});

async function renderScreen(nav: string): Promise<string> {
  const box = document.createElement("div");
  document.body.append(box);
  mounted = createRoot(box);
  const kit = standardKit({
    useMe: hookOf({ did: SNAP.me }),
    useLink: hookOf("up" as const),
  });
  const renderFactorySlot = ((name: string): ReactNode => <i data-factory={name} />) as unknown as VaultProps["renderFactorySlot"];
  await act(async () => {
    mounted?.render(
      <VaultPage
        {...kit}
        renderFactorySlot={renderFactorySlot}
        sub=""
        useVault={hookOf(SNAP)}
        useFolder={hookOf({
          supported: true,
          status: "active" as const,
          didDir: "did_zu_ewvi7nxzyoun6zhxrhs64oiz",
          fileCount: 6,
          lastSyncedAt: 1_795_000_000_000,
          error: undefined,
        })}
        useStore={hookOf({ nav, mobileIn: false })}
        actions={{ pickNav: () => {}, backToIndex: () => {} }}
        readHostSpace={async () => {}}
        pinMissingFiles={async () => ({ fetched: 0, stillMissing: 0 })}
        clearCityCache={async () => 0}
        inspectEntry={async () => undefined}
        previewFile={async () => ({ totalItems: 0, syncCount: 0, localOnlyCount: 0, cityName: "清迈", needsPassphrase: false })}
        exportCarFile={async () => ({ bytes: 512, name: "vault.car" })}
        exportReadableFile={async () => undefined}
        importFile={async () => ({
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
        })}
        connectFolder={async () => {}}
        reconnectFolder={async () => {}}
        syncFolderNow={async () => {}}
        disconnectFolder={async () => {}}
        copyText={async () => true}
        t={domain("pol-vault")}
      />,
    );
  });
  return lines(box.innerHTML);
}

const SCREENS: Readonly<Record<string, string>> = {
  all: "all",
  media: "media",
};

for (const [name, nav] of Object.entries(SCREENS)) {
  test(`Vault screen ${name} matches kept snapshot`, async () => {
    const html = await renderScreen(nav);
    const file = join(DIR, `${name}.html`);
    if (process.env.UPDATE_SCREENS === "1") {
      mkdirSync(DIR, { recursive: true });
      writeFileSync(file, html);
    }
    expect(html).toBe(readFileSync(file, "utf8"));
  });
}
