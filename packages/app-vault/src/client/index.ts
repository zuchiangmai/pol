import { domain } from "@pol/locale/words";
import type { PodMirrorTarget, PodMirrorTargetSnapshot } from "@pol/pod";
import { withSaid } from "@pol/ui/helpers";
import { PageSkeleton } from "@pol/ui-kit/page-state";
import type {} from "@pol/ui-layout";
import type { Context } from "cordis";
import { createElement, lazy, type ReactNode, Suspense } from "react";
import { VAULT_HOME, type VaultModel, type VaultSnapshot } from "../model.ts";
import { copyToClipboard, downloadBinary, downloadText } from "./browser.ts";
import { type VaultFace, type VaultProps, vaultUiStore } from "./face.ts";
import { type VaultNavFace, VaultSettingsNav } from "./nav.tsx";

const LazyVaultPage = lazy(async () => ({ default: (await import("./page.tsx")).VaultPage }));
function VaultPage(props: VaultProps): ReactNode {
  const title = props.t("数据舱");
  const bar = props.renderFactorySlot("city.bar", { title, picture: { art: "seal" }, goBack: () => props.go("/settings") });
  const line = props.renderFactorySlot("city.line", {});
  const fallback = createElement("div", { className: "vault-frame" }, bar, line, createElement(PageSkeleton, { label: title }));
  return createElement(Suspense, { fallback }, createElement(LazyVaultPage, props));
}

export const inject = ["slots", "layout", "model.vault", "pod"];

function archiveStamp(): string {
  return new Date().toISOString().slice(0, 10);
}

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
      connectFolder: () => folder.connect(),
      reconnectFolder: () => folder.reconnect(),
      syncFolderNow: () => folder.syncNow(),
      disconnectFolder: () => folder.disconnect(),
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
    connectFolder: wrapped.connectFolder,
    reconnectFolder: wrapped.reconnectFolder,
    syncFolderNow: wrapped.syncFolderNow,
    disconnectFolder: wrapped.disconnectFolder,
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
    exact: [VAULT_HOME, "/settings/pod", "/vault"],
    prefixes: [`${VAULT_HOME}/`, "/vault/"],
    title: () => tVault("数据舱"),
    wide: true,
    draws: () => [{ key: "app-vault", sub: "" }],
  });
  const redirectVaultAlias = (): void => {
    const info = ctx.layout.panelInfo.getSnapshot();
    if (info.path !== "/vault" && !info.path.startsWith("/vault/")) return;
    const rest = info.path.slice("/vault".length);
    ctx.layout.go(`${VAULT_HOME}${rest}${info.search}${info.hash}`, { replace: true });
  };
  ctx.effect(() => {
    redirectVaultAlias();
    return ctx.layout.panelInfo.subscribe(redirectVaultAlias);
  }, "app-vault.redirect");
}
