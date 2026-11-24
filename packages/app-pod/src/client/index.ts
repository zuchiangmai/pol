// Interface plugin for @pol/app-pod (`./client`): binds browser capabilities
// (`.car` download/upload, `navigator.storage.persist`, and Logseq-style File System
// Access API live directory sync) outside React components and registers `/settings/pod`.

import { domain } from "@pol/locale/words";
import { withSaid } from "@pol/ui/helpers";
import type {} from "@pol/ui-layout";
import type { Context } from "cordis";
import { POD_HOME } from "../model.ts";
import { copyToClipboard, createPersistedStorageController, downloadBinary, downloadText } from "./browser.ts";
import { type PodFace, podUiStore } from "./face.ts";
import { createLiveFolderController } from "./folder.ts";
import { PodPage } from "./page.tsx";

export const inject = ["slots", "layout", "model.pod"];

function archiveStamp(): string {
  return new Date().toISOString().slice(0, 10);
}

export function apply(ctx: Context): void {
  const model = ctx["model.pod"];
  const persisted = createPersistedStorageController();
  const folder = createLiveFolderController(model);
  ctx.effect(() => () => folder.dispose(), "app-pod.folder");

  const wrapped = withSaid(
    {
      readHostSpace: model.readHostSpace,
      recoverFromHost: model.recoverFromHost,
      pinMissingFiles: model.pinMissingFiles,
      syncPortableToCity: model.syncPortableToCity,
      clearLocalType: model.clearLocalType,
      inspectRecord: model.inspectRecord,
      verifyAll: model.verifyAll,
      exportCar: model.exportCar,
      exportReadable: model.exportReadable,
      importArchive: model.importArchive,
    },
    "pol-pod",
  );

  const face = (): PodFace => ({
    hooks: {
      pod: model.sources.pod,
      folder: folder.source,
      persisted: persisted.source,
    },
    readHostSpace: wrapped.readHostSpace,
    recoverFromHost: wrapped.recoverFromHost,
    pinMissingFiles: wrapped.pinMissingFiles,
    syncPortableToCity: wrapped.syncPortableToCity,
    clearLocalType: wrapped.clearLocalType,
    inspectRecord: wrapped.inspectRecord,
    verifyAll: wrapped.verifyAll,
    requestPersist: persisted.request,
    exportCarFile: async (options) => {
      const chunks = await wrapped.exportCar(options);
      const name = `pod-${archiveStamp()}.car`;
      const bytes = downloadBinary(name, chunks, "application/vnd.ipld.car");
      return { bytes, name };
    },
    exportReadableFile: async (scope) => {
      const text = await wrapped.exportReadable(scope);
      return downloadText(`pod-${archiveStamp()}.json`, text);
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

  const store = podUiStore();
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "app-pod", locale: "pol-pod", store, inject: face }, PodPage));

  const tPod = domain("pol-pod");
  ctx.layout.page({
    key: "app-pod",
    exact: [POD_HOME],
    prefixes: [`${POD_HOME}/`],
    title: () => tPod("Pod"),
    wide: true,
    draws: () => [{ key: "app-pod", sub: "" }],
  });
}
