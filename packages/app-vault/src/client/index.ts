// Interface plugin for @pol/app-vault (`./client`): binds browser capabilities
// (`.car` download/upload and DID-rooted File System Access API disk sync)
// outside React components and registers `/settings/vault` (plus legacy `/settings/pod`).

import { domain } from "@pol/locale/words";
import type { PodMirrorTarget, PodMirrorTargetSnapshot } from "@pol/pod";
import { withSaid } from "@pol/ui/helpers";
import type {} from "@pol/ui-layout";
import type { Context } from "cordis";
import { VAULT_HOME, type VaultModel, type VaultSnapshot } from "../model.ts";
import { copyToClipboard, downloadBinary, downloadText } from "./browser.ts";
import { type VaultFace, vaultUiStore } from "./face.ts";
import { type VaultNavFace, VaultPage, VaultSettingsNav } from "./page.tsx";

export const inject = ["slots", "layout", "model.vault", "pod"];

function archiveStamp(): string {
  return new Date().toISOString().slice(0, 10);
}

/** What the Pod's disk mirror (`ctx.pod.createFolderController`) reads of the vault: one snapshot for each of the vault's. */
function mirrorOf(model: VaultModel): PodMirrorTarget {
  let seen: VaultSnapshot | undefined;
  let last: PodMirrorTargetSnapshot | undefined;
  const getSnapshot = (): PodMirrorTargetSnapshot => {
    const now = model.sources.vault.getSnapshot();
    if (now !== seen || last === undefined) {
      seen = now;
      last = {
        revision: now.revision,
        me: now.me,
        knownRecordCids: now.knownRecordCids,
        localMediaCids: now.media.items.filter((m) => m.local).map((m) => m.cid),
      };
    }
    return last;
  };
  return {
    source: { getSnapshot, subscribe: (listener) => model.sources.vault.subscribe(listener) },
    buildMirrorFiles: () => model.buildMirrorFiles({ scope: "mine", includeFiles: true, includeLocalData: true }),
    importDiskBlocks: (input) => model.importDiskBlocks(input),
    importLegacyArchive: (bytes) => model.importArchive(bytes, { syncToCity: true }),
  };
}

export function apply(ctx: Context): void {
  const model = ctx["model.vault"];
  const folder = ctx.pod.createFolderController(mirrorOf(model));
  ctx.effect(() => () => folder.dispose(), "app-vault.folder");

  const wrapped = withSaid(
    {
      readHostSpace: model.readHostSpace,
      pinMissingFiles: model.pinMissingFiles,
      clearCityCache: model.clearCityCache,
      inspectEntry: model.inspectEntry,
      previewArchive: model.previewArchive,
      exportCar: model.exportCar,
      exportReadable: model.exportReadable,
      importArchive: model.importArchive,
    },
    "pol-vault",
  );

  const filePrefix = (): string => {
    const me = model.sources.vault.getSnapshot().me;
    return me ? folder.source.getSnapshot().didDir.slice(0, 20) : "vault";
  };

  const face = (): VaultFace => ({
    hooks: {
      vault: model.sources.vault,
      folder: folder.source,
    },
    readHostSpace: wrapped.readHostSpace,
    pinMissingFiles: wrapped.pinMissingFiles,
    clearCityCache: wrapped.clearCityCache,
    inspectEntry: wrapped.inspectEntry,
    previewFile: async (file) => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      return wrapped.previewArchive(bytes);
    },
    exportCarFile: async (options) => {
      const chunks = await wrapped.exportCar(options);
      const name = `${filePrefix()}-${archiveStamp()}.car`;
      const bytes = downloadBinary(name, chunks, "application/vnd.ipld.car");
      return { bytes, name };
    },
    exportReadableFile: async (scope) => {
      const text = await wrapped.exportReadable(scope);
      return downloadText(`${filePrefix()}-${archiveStamp()}.json`, text);
    },
    importFile: async (file, options) => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      return wrapped.importArchive(bytes, options);
    },
    connectFolder: () => folder.connect(),
    reconnectFolder: () => folder.reconnect(),
    syncFolderNow: () => folder.syncNow(),
    disconnectFolder: () => folder.disconnect(),
    copyText: copyToClipboard,
  });

  const store = vaultUiStore();
  ctx.slots.inject("main", () =>
    ctx.slots.register({ name: "main", key: "app-vault", locale: "pol-vault", store, inject: face }, VaultPage),
  );

  const navFace = (): VaultNavFace => ({
    hooks: { vault: model.sources.vault },
  });
  ctx.slots.inject("hall.section", () =>
    ctx.slots.register({ name: "hall.section", id: "vault", order: 5, locale: "pol-vault", inject: navFace }, VaultSettingsNav),
  );

  const tVault = domain("pol-vault");
  ctx.layout.page({
    key: "app-vault",
    exact: [VAULT_HOME, "/settings/pod"],
    prefixes: [`${VAULT_HOME}/`],
    title: () => tVault("数据舱"),
    wide: true,
    draws: () => [{ key: "app-vault", sub: "" }],
  });
}
