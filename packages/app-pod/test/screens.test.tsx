// @vitest-environment happy-dom
//
// Screen HTML snapshots for @pol/app-pod (`docs/前端质量标准.md` #21): verifies exact
// rendered markup for the privacy-rings overview and the domain/orphan-data pane.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { PodProps, PodTab } from "../src/client/face.ts";
import type { PodSnapshot } from "../src/model.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("pol.langs", JSON.stringify(["zh-Hans"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { PodPage } = await import("../src/client/page.tsx");

const DIR = join(import.meta.dirname, "screens");
const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;

const SNAP: PodSnapshot = {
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
          key: "slotkey1",
          versions: 1,
          cipherBytes: 1024,
          paddedKiB: 1,
          preview: "1 座城 · 2 项应用选择",
          refused: undefined,
        },
      ],
      records: 1,
      cipherBytes: 1024,
    },
    public: {
      mine: 3,
      v02Mine: 1,
      others: 8,
      activePaths: 3,
      historyVersions: 1,
      removals: 0,
      bytes: 2048,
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
      count: 1,
      pending: 0,
      refused: 0,
    },
  ],
  timeline: [{ month: "2026-11", count: 4 }],
};

let mounted: Root | undefined;
afterEach(async () => {
  await act(async () => mounted?.unmount());
  mounted = undefined;
  document.body.replaceChildren();
});

async function renderScreen(tab: PodTab): Promise<string> {
  const box = document.createElement("div");
  document.body.append(box);
  mounted = createRoot(box);
  const kit = standardKit({
    useMe: hookOf({ did: SNAP.me }),
    useLink: hookOf("up" as const),
  });
  const renderFactorySlot = ((name: string): ReactNode => <i data-factory={name} />) as unknown as PodProps["renderFactorySlot"];
  await act(async () => {
    mounted?.render(
      <PodPage
        {...kit}
        renderFactorySlot={renderFactorySlot}
        sub=""
        usePod={hookOf(SNAP)}
        useFolder={hookOf({
          supported: true,
          status: "active" as const,
          folderName: "MyZuPod",
          fileCount: 5,
          lastSyncedAt: 1_795_000_000_000,
          error: undefined,
        })}
        usePersisted={hookOf({ can: true, persisted: true })}
        useStore={hookOf({ tab, reachFilter: "" as const })}
        actions={{ setTab: () => {}, setReachFilter: () => {} }}
        readHostSpace={async () => {}}
        recoverFromHost={async () => ({ before: 3, after: 3 })}
        pinMissingFiles={async () => ({ fetched: 0, stillMissing: 0 })}
        syncPortableToCity={async () => ({ queuedRecords: 0, queuedFiles: 0 })}
        clearLocalType={async () => 0}
        inspectRecord={async () => undefined}
        verifyAll={async () => ({ passed: 4, unchecked: 0, failed: [] })}
        requestPersist={async () => true}
        exportCarFile={async () => ({ bytes: 512, name: "pod.car" })}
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
        t={domain("pol-pod")}
      />,
    );
  });
  return lines(box.innerHTML);
}

const SCREENS: Readonly<Record<string, PodTab>> = {
  overview: "overview",
  domains: "domains",
};

for (const [name, tab] of Object.entries(SCREENS)) {
  test(`Pod screen ${name} matches kept snapshot`, async () => {
    const html = await renderScreen(tab);
    const file = join(DIR, `${name}.html`);
    if (process.env.UPDATE_SCREENS === "1") {
      mkdirSync(DIR, { recursive: true });
      writeFileSync(file, html);
    }
    expect(html).toBe(readFileSync(file, "utf8"));
  });
}
