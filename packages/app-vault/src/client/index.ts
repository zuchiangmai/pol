// Interface plugin for @pol/app-vault (`./client`): binds browser capabilities
// (`.car` download/upload and DID-rooted File System Access API disk sync)
// outside React components and registers `/settings/vault` (plus legacy `/settings/pod`).

import { domain } from "@pol/locale/words";
import { withSaid } from "@pol/ui/helpers";
import type {} from "@pol/ui-layout";
import type { Context } from "cordis";
import { VAULT_HOME } from "../model.ts";
import { copyToClipboard, downloadBinary, downloadText } from "./browser.ts";
import { type VaultFace, vaultUiStore } from "./face.ts";
import { clientDidDir, createLiveFolderController } from "./folder.ts";
import { type VaultNavFace, VaultPage, VaultSettingsNav } from "./page.tsx";

export const inject = ["slots", "layout", "model.vault"];

function archiveStamp(): string {
  return new Date().toISOString().slice(0, 10);
}

export function apply(ctx: Context): void {
  const model = ctx["model.vault"];
  const folder = createLiveFolderController(model);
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
    return me ? clientDidDir(me).slice(0, 20) : "vault";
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
