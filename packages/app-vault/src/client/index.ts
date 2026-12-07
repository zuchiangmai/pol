import type { ActionOutcome } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import { bindCommands, defineStore } from "@pol/ui/helpers";
import type { PanelInfo } from "@pol/ui-layout";
import type { Context } from "cordis";
import { createElement, type ReactNode, useEffect } from "react";
import { VAULT_HOME } from "../model.ts";
import { type VaultFace, type VaultNavFace, type VaultProps, VaultSettingsNav, type VaultUiState } from "./nav.tsx";
import type * as PageMod from "./page.tsx";

export const inject = ["slots", "layout", "model.vault"];

const KEY = "app-vault";

type IdleHost = {
  readonly requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number;
  readonly cancelIdleCallback?: (id: number) => void;
};

function scheduleIdle(cb: () => void): () => void {
  let off = false;
  let t: ReturnType<typeof setTimeout> | undefined;
  let id: number | undefined;
  const h = globalThis as IdleHost;
  const run = (): void => {
    if (off) return;
    const d = typeof document !== "undefined" ? document.documentElement.dataset : undefined;
    if (d?.polBoot && d.polReady !== "1") {
      t = setTimeout(run, 200);
      return;
    }
    if (typeof h.requestIdleCallback === "function") id = h.requestIdleCallback(() => !off && cb(), { timeout: 2_000 });
    else t = setTimeout(() => !off && cb(), 50);
  };
  t = setTimeout(run, 0);
  return () => {
    off = true;
    if (t !== undefined) clearTimeout(t);
    if (id !== undefined) h.cancelIdleCallback?.(id);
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
  return createElement(
    "div",
    { className: "vault-frame" },
    props.renderFactorySlot("city.bar", { title: props.t("Data Vault"), picture: { art: "pithos" }, goBack: () => props.go("/settings") }),
    props.renderFactorySlot("city.line", {}),
  );
}

const vaultUiStore = () =>
  defineStore({
    init: (): VaultUiState => ({ nav: "all", mobileIn: false }),
    actions: {
      pickNav(state, nav: string) {
        state.nav = nav;
        state.mobileIn = typeof window !== "undefined" && window.innerWidth <= 759;
      },
      backToIndex(state) {
        state.mobileIn = false;
      },
    },
  });

async function unwrap<T>(call: Promise<ActionOutcome<T>>): Promise<T> {
  const res = await call;
  if (res.ok) return res.data;
  throw new Error(res.error.messageKey);
}

export async function apply(ctx: Context): Promise<void> {
  const model = ctx["model.vault"];
  const cmds = bindCommands(model.commands, "pol-vault");
  const stamp = () => new Date().toISOString().slice(0, 10);
  const filePrefix = () => (model.sources.vault.getSnapshot().me ? model.sources.folder.getSnapshot().didDir.slice(0, 20) : "vault");

  let mod: typeof PageMod | undefined;
  let loading: Promise<void> | undefined;
  let mainOpen = false;
  let offPage: (() => void) | undefined;

  const face = (): VaultFace => ({
    hooks: { vault: model.sources.vault, folder: model.sources.folder },
    readHostSpace: async () => void (await unwrap(cmds.sync({ action: "hostSpace" }))),
    pinMissingFiles: async () => {
      const r = await unwrap(cmds.sync({ action: "pinFiles" }));
      return { fetched: r.fetched ?? 0, stillMissing: r.stillMissing ?? 0 };
    },
    clearCityCache: async (cityDid) => (await unwrap(cmds.clear({ cityDid }))).removed,
    inspectEntry: async (id) => {
      const r = await cmds.inspect({ id });
      if (r.ok) return r.data.entry;
      if (r.error.code === "not_found") return undefined;
      throw new Error(r.error.messageKey);
    },
    previewFile: async (file) => unwrap(cmds.previewArchive({ bytes: new Uint8Array(await file.arrayBuffer()) })),
    exportCarFile: async (options) => {
      const { bytes } = await unwrap(cmds.exportCar(options));
      const name = `${filePrefix()}-${stamp()}.car`;
      return { bytes: mod ? mod.downloadBinary(name, [bytes], "application/vnd.ipld.car") : bytes.byteLength, name };
    },
    exportReadableFile: async (scope) => {
      const { json } = await unwrap(cmds.exportReadable({ scope }));
      return mod ? mod.downloadText(`${filePrefix()}-${stamp()}.json`, json) : undefined;
    },
    importFile: async (file, options) => unwrap(cmds.importCar({ bytes: new Uint8Array(await file.arrayBuffer()), ...options })),
    connectFolder: async () => void (await unwrap(cmds.folder({ action: "connect" }))),
    reconnectFolder: async () => void (await unwrap(cmds.folder({ action: "reconnect" }))),
    syncFolderNow: async () => void (await unwrap(cmds.folder({ action: "sync" }))),
    disconnectFolder: async () => void (await unwrap(cmds.folder({ action: "disconnect" }))),
    copyText: (text) => (mod ? mod.copyToClipboard(text) : Promise.resolve(false)),
  });

  const store = vaultUiStore();
  const navFace = (): VaultNavFace => ({ hooks: { vault: model.sources.vault } });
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

  const onNeed = (): void => void ensureLoaded();
  const registerPage = (): void => {
    if (!mainOpen || !ctx.fiber.uid) return;
    offPage?.();
    offPage = mod
      ? ctx.slots.register({ name: "main", key: KEY, locale: "pol-vault", store, inject: face }, mod.VaultPage)
      : ctx.slots.register({ name: "main", key: KEY, locale: "pol-vault", store, inject: () => ({ ...face(), onNeed }) }, PendingVault);
  };

  const ensureLoaded = (): Promise<void> => {
    if (mod) return Promise.resolve();
    loading ??= import("./page.tsx")
      .then((m) => {
        mod = m;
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
    ctx.layout.go(`${VAULT_HOME}${info.path.slice("/vault".length)}${info.search}${info.hash}`, { replace: true });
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
          if (!gone && mod) stop = mod.records(ctx);
        }),
    );
    return () => {
      gone = true;
      idle();
      stop?.();
    };
  }, "app-vault.preload");
  ctx.on("link/state", (state) => {
    if (state === "up" && !mod && targetsVault(ctx.layout.panelInfo.getSnapshot())) void ensureLoaded();
  });
  if (targetsVault(ctx.layout.panelInfo.getSnapshot())) await ensureLoaded();
}
