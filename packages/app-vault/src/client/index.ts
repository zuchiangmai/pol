import { domain } from "@pol/locale/words";
import type { PodMirrorTarget, PodMirrorTargetSnapshot } from "@pol/pod";
import { withSaid } from "@pol/ui/helpers";
import type { PanelInfo } from "@pol/ui-layout";
import type { Context } from "cordis";
import { createElement, type ReactNode, useEffect } from "react";
import { VAULT_HOME, type VaultModel, type VaultSnapshot } from "../model.ts";
import { copyToClipboard, downloadBinary, downloadText } from "./browser.ts";
import { type VaultFace, type VaultProps, vaultUiStore } from "./face.ts";
import { type VaultNavFace, VaultSettingsNav } from "./nav.tsx";
import type { records, VaultPage as VaultPageComponent } from "./page.tsx";

export const inject = ["slots", "layout", "model.vault", "pod"];

const KEY = "app-vault";

interface IdleHost {
  readonly requestIdleCallback?: (cb: () => void, options?: { timeout: number }) => number;
  readonly cancelIdleCallback?: (id: number) => void;
}

function scheduleIdle(cb: () => void): () => void {
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let idleId: number | undefined;
  const host = globalThis as IdleHost;
  const run = (): void => {
    if (cancelled) return;
    if (typeof document !== "undefined") {
      const root = document.documentElement;
      if (root.dataset.polBoot && root.dataset.polReady !== "1") {
        timer = setTimeout(run, 200);
        return;
      }
    }
    if (typeof host.requestIdleCallback === "function") {
      idleId = host.requestIdleCallback(
        () => {
          idleId = undefined;
          if (!cancelled) cb();
        },
        { timeout: 2_000 },
      );
    } else {
      timer = setTimeout(() => {
        timer = undefined;
        if (!cancelled) cb();
      }, 50);
    }
  };
  timer = setTimeout(run, 0);
  return () => {
    cancelled = true;
    if (timer !== undefined) clearTimeout(timer);
    if (idleId !== undefined) host.cancelIdleCallback?.(idleId);
  };
}

const targetsVault = (at: PanelInfo): boolean =>
  at.activePanelId === KEY ||
  at.path === VAULT_HOME ||
  at.path.startsWith(`${VAULT_HOME}/`) ||
  at.path === "/settings/pod" ||
  at.path === "/vault" ||
  at.path.startsWith("/vault/");

function PendingVault(props: VaultProps & { readonly onNeed?: () => void }): ReactNode {
  const { onNeed } = props;
  useEffect(() => {
    onNeed?.();
  }, [onNeed]);
  const title = props.t("Data Vault");
  const bar = props.renderFactorySlot("city.bar", { title, picture: { art: "pithos" }, goBack: () => props.go("/settings") });
  const line = props.renderFactorySlot("city.line", {});
  return createElement("div", { className: "vault-frame" }, bar, line);
}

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

export async function apply(ctx: Context): Promise<void> {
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
  const navFace = (): VaultNavFace => ({
    hooks: { vault: model.sources.vault },
  });
  ctx.slots.inject("hall.section", () =>
    ctx.slots.register({ name: "hall.section", id: "vault", order: 5, locale: "pol-vault", inject: navFace }, VaultSettingsNav),
  );

  const tVault = domain("pol-vault");
  ctx.layout.page({
    key: KEY,
    exact: [VAULT_HOME, "/settings/pod", "/vault"],
    prefixes: [`${VAULT_HOME}/`, "/vault/"],
    title: () => tVault("Vault"),
    wide: true,
    draws: () => [{ key: KEY, sub: "" }],
  });

  let loaded: typeof VaultPageComponent | undefined;
  let widget: typeof records | undefined;
  let loading: Promise<void> | undefined;
  let mainOpen = false;
  let offPage: (() => void) | undefined;

  const onNeed = (): void => {
    void ensureLoaded();
  };

  const registerPage = (): void => {
    if (!mainOpen || !ctx.fiber.uid) return;
    offPage?.();
    offPage = undefined;
    offPage = loaded
      ? ctx.slots.register({ name: "main", key: KEY, locale: "pol-vault", store, inject: face }, loaded)
      : ctx.slots.register({ name: "main", key: KEY, locale: "pol-vault", store, inject: () => ({ ...face(), onNeed }) }, PendingVault);
  };

  const ensureLoaded = (): Promise<void> => {
    if (loaded) return Promise.resolve();
    loading ??= import("./page.tsx")
      .then((mod) => {
        loaded = mod.VaultPage;
        widget = mod.records;
        registerPage();
      })
      .catch(() => undefined)
      .finally(() => {
        loading = undefined;
      });
    return loading;
  };

  ctx.slots.inject("main", () => {
    mainOpen = true;
    registerPage();
    return () => {
      mainOpen = false;
      offPage?.();
      offPage = undefined;
    };
  });

  const redirectVaultAlias = (): void => {
    const info = ctx.layout.panelInfo.getSnapshot();
    if (targetsVault(info)) void ensureLoaded();
    if (info.path !== "/vault" && !info.path.startsWith("/vault/")) return;
    const rest = info.path.slice("/vault".length);
    ctx.layout.go(`${VAULT_HOME}${rest}${info.search}${info.hash}`, { replace: true });
  };
  ctx.effect(() => {
    redirectVaultAlias();
    return ctx.layout.panelInfo.subscribe(redirectVaultAlias);
  }, "app-vault.redirect");
  ctx.effect(() => {
    let stop: (() => void) | undefined;
    let gone = false;
    const idle = scheduleIdle(
      () =>
        void ensureLoaded().then(() => {
          if (!gone && widget) stop = widget(ctx);
        }),
    );
    return () => {
      gone = true;
      idle();
      stop?.();
    };
  }, "app-vault.preload");
  ctx.on("link/state", (state) => {
    if (state === "up" && !loaded && targetsVault(ctx.layout.panelInfo.getSnapshot())) void ensureLoaded();
  });
  if (targetsVault(ctx.layout.panelInfo.getSnapshot())) await ensureLoaded();
}
