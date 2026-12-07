import type { EntryProps, MainProps, Source, SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";
import { PageBar } from "@pol/ui-kit/page-bar";
import { Sheet } from "@pol/ui-kit/sheet";
import type { PodcastHostSlotOwner } from "@pol-market/podcast";
import { type FormEvent, type ReactNode, useState } from "react";
import type { R2BucketConfig, R2ConfigInput, R2PushStatus } from "../model.ts";
import "./r2.css";

export interface R2Face {
  readonly hooks: {
    readonly config: Source<R2BucketConfig>;
    readonly status: Source<R2PushStatus>;
  };
  saveConfig(input: R2ConfigInput): Promise<R2BucketConfig>;
  rotateVaultKey(): Promise<string>;
  pushToR2(draftId?: string): Promise<{ readonly feedUrl: string; readonly encryptedTracks: number }>;
  copy(text: string): Promise<boolean>;
}

interface R2UiState {
  sheetOpen: boolean;
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  publicBaseUrl: string;
  encryptVault: boolean;
}

export const r2UiStore = () =>
  defineStore({
    init: (): R2UiState => ({
      sheetOpen: false,
      endpoint: "",
      bucket: "podcast",
      region: "auto",
      accessKeyId: "",
      secretAccessKey: "",
      publicBaseUrl: "",
      encryptVault: true,
    }),
    actions: {
      openConfig(state, cfg: R2BucketConfig) {
        state.endpoint = cfg.endpoint;
        state.bucket = cfg.bucket || "podcast";
        state.region = cfg.region || "auto";
        state.accessKeyId = cfg.accessKeyId;
        state.secretAccessKey = cfg.secretAccessKey;
        state.publicBaseUrl = cfg.publicBaseUrl;
        state.encryptVault = cfg.encryptVault;
        state.sheetOpen = true;
      },
      setSheetOpen(state, open: boolean) {
        state.sheetOpen = open;
      },
      patchField(state, patch: Partial<Omit<R2UiState, "sheetOpen">>) {
        Object.assign(state, patch);
      },
    },
  });

interface R2StoreProps {
  readonly useStore?: SourceHook<R2UiState>;
  readonly actions?: {
    readonly openConfig: (cfg: R2BucketConfig) => void;
    readonly setSheetOpen: (open: boolean) => void;
    readonly patchField: (patch: Partial<Omit<R2UiState, "sheetOpen">>) => void;
  };
}

type R2PanelProps = EntryProps<"podcast.host", R2Face, never, "podcast-r2"> & R2StoreProps;
type R2PageProps = MainProps<R2Face, "podcast-r2"> & R2StoreProps;

function useR2FormState(useStore: R2StoreProps["useStore"], actions: R2StoreProps["actions"]) {
  const [localState, setLocalState] = useState<R2UiState>(() => ({
    sheetOpen: false,
    endpoint: "",
    bucket: "podcast",
    region: "auto",
    accessKeyId: "",
    secretAccessKey: "",
    publicBaseUrl: "",
    encryptVault: true,
  }));
  const fallbackStore: SourceHook<R2UiState> = (pick) => pick(localState);
  const readStore = useStore ?? fallbackStore;
  const form = readStore((s) => s);
  const openConfig = actions
    ? actions.openConfig
    : (cfg: R2BucketConfig) =>
        setLocalState({
          sheetOpen: true,
          endpoint: cfg.endpoint,
          bucket: cfg.bucket || "podcast",
          region: cfg.region || "auto",
          accessKeyId: cfg.accessKeyId,
          secretAccessKey: cfg.secretAccessKey,
          publicBaseUrl: cfg.publicBaseUrl,
          encryptVault: cfg.encryptVault,
        });
  const setSheetOpen = actions ? actions.setSheetOpen : (open: boolean) => setLocalState((prev) => ({ ...prev, sheetOpen: open }));
  const patchField = actions
    ? actions.patchField
    : (patch: Partial<Omit<R2UiState, "sheetOpen">>) => setLocalState((prev) => ({ ...prev, ...patch }));
  return { form, openConfig, setSheetOpen, patchField };
}

interface ConfigCardProps {
  readonly cfg: R2BucketConfig;
  readonly status: R2PushStatus;
  readonly form: R2UiState;
  readonly openConfig: (cfg: R2BucketConfig) => void;
  readonly setSheetOpen: (open: boolean) => void;
  readonly patchField: (patch: Partial<Omit<R2UiState, "sheetOpen">>) => void;
  readonly saveConfig: R2Face["saveConfig"];
  readonly rotateVaultKey: R2Face["rotateVaultKey"];
  readonly copy: R2Face["copy"];
  readonly toast: R2PageProps["toast"];
  readonly t: R2PageProps["t"];
  readonly owner?: PodcastHostSlotOwner;
  readonly pushToR2?: R2Face["pushToR2"];
}

function R2ConfigCard({
  cfg,
  status,
  form,
  openConfig,
  setSheetOpen,
  patchField,
  saveConfig,
  rotateVaultKey,
  copy,
  toast,
  t,
  owner,
  pushToR2,
}: ConfigCardProps): ReactNode {
  const ready = Boolean(cfg.endpoint && cfg.bucket && cfg.accessKeyId && cfg.secretAccessKey && cfg.publicBaseUrl);
  const feedUrl = cfg.publicBaseUrl ? `${cfg.publicBaseUrl.replace(/\/+$/, "")}/feed.xml` : "";
  const openConfigSheet = (): void => openConfig(cfg);

  const handleSave = async (e?: FormEvent): Promise<void> => {
    e?.preventDefault();
    try {
      await saveConfig({
        endpoint: form.endpoint,
        bucket: form.bucket,
        region: form.region,
        accessKeyId: form.accessKeyId,
        secretAccessKey: form.secretAccessKey,
        publicBaseUrl: form.publicBaseUrl,
        encryptVault: form.encryptVault,
      });
      setSheetOpen(false);
      toast(t("R2 settings saved"));
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), true);
    }
  };

  const handlePush = async (): Promise<void> => {
    if (!ready || !owner || !pushToR2) {
      openConfigSheet();
      return;
    }
    try {
      const res = await pushToR2(owner.draftId ?? owner.draftCode);
      toast(
        res.encryptedTracks > 0 ? `${t("RSS feed and encrypted tracks uploaded")} (${res.encryptedTracks})` : t("Uploaded to the R2 feed"),
      );
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), true);
    }
  };

  return (
    <div className="pod-r2-box">
      {owner ? (
        <div className="pod-r2-hd">
          <span className="pod-r2-title">
            <i className={`pod-r2-dot ${ready ? "ready" : ""}`} />
            <span>{t("R2 Feed")}</span>
          </span>
          <button type="button" className="pod-r2-btn" onClick={openConfigSheet}>
            {t("Settings")}
          </button>
        </div>
      ) : null}

      {feedUrl ? (
        <div className="pod-r2-url">
          <code>{feedUrl}</code>
          <button
            type="button"
            className="pod-r2-btn"
            onClick={async () => {
              if (await copy(feedUrl)) toast(t("RSS feed URL copied"));
            }}
          >
            {t("Copy")}
          </button>
        </div>
      ) : (
        <span style={{ color: "var(--ui-muted)" }}>
          {t("Host a public RSS feed on your own S3 or R2 storage, with end-to-end encrypted backups of the original tracks.")}
        </span>
      )}

      <div className="pod-r2-actions">
        <span style={{ fontSize: "11.5px", color: "var(--ui-muted)" }}>
          {status.busy ? t(status.step) : cfg.encryptVault ? t("AES-256 backup encryption is on") : t("Public RSS feed only")}
        </span>
        {owner && pushToR2 ? (
          <button
            type="button"
            className="pod-r2-btn primary"
            disabled={status.busy || !(owner.draftId || owner.draftCode)}
            onClick={handlePush}
          >
            {status.busy ? t("Uploading…") : ready ? t("Upload to R2") : t("Set Up R2")}
          </button>
        ) : (
          <button type="button" className="pod-r2-btn primary" onClick={openConfigSheet}>
            {ready ? t("Settings") : t("Set Up R2")}
          </button>
        )}
      </div>

      <Sheet
        open={form.sheetOpen}
        onOpenChange={setSheetOpen}
        title={t("S3 or Cloudflare R2 Settings")}
        closeLabel={t("Close")}
        actions={
          <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end" }}>
            <button type="button" className="pod-r2-btn" onClick={() => setSheetOpen(false)}>
              {t("Cancel")}
            </button>
            <button type="button" className="pod-r2-btn primary" onClick={() => void handleSave()}>
              {t("Save")}
            </button>
          </div>
        }
      >
        <form onSubmit={(e) => void handleSave(e)} style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
          <label className="pod-r2-field">
            <span>{t("S3 endpoint")}</span>
            <input
              type="url"
              className="pod-r2-input"
              placeholder="https://<account>.r2.cloudflarestorage.com"
              value={form.endpoint}
              onChange={(e) => patchField({ endpoint: e.target.value })}
            />
          </label>
          <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: "8px" }}>
            <label className="pod-r2-field">
              <span>{t("Bucket")}</span>
              <input type="text" className="pod-r2-input" value={form.bucket} onChange={(e) => patchField({ bucket: e.target.value })} />
            </label>
            <label className="pod-r2-field">
              <span>{t("Region")}</span>
              <input type="text" className="pod-r2-input" value={form.region} onChange={(e) => patchField({ region: e.target.value })} />
            </label>
          </div>
          <label className="pod-r2-field">
            <span>{t("Access key ID")}</span>
            <input
              type="text"
              className="pod-r2-input"
              value={form.accessKeyId}
              onChange={(e) => patchField({ accessKeyId: e.target.value })}
            />
          </label>
          <label className="pod-r2-field">
            <span>{t("Secret access key")}</span>
            <input
              type="password"
              className="pod-r2-input"
              value={form.secretAccessKey}
              onChange={(e) => patchField({ secretAccessKey: e.target.value })}
            />
          </label>
          <label className="pod-r2-field">
            <span>{t("Public URL")}</span>
            <input
              type="url"
              className="pod-r2-input"
              placeholder="https://pod.example.com"
              value={form.publicBaseUrl}
              onChange={(e) => patchField({ publicBaseUrl: e.target.value })}
            />
          </label>

          <div className="pod-r2-switch">
            <span>{t("End-to-end encrypted backup of original tracks")}</span>
            <button
              type="button"
              role="switch"
              aria-checked={form.encryptVault}
              className="pod-r2-btn"
              onClick={() => patchField({ encryptVault: !form.encryptVault })}
            >
              {form.encryptVault ? t("On") : t("Close")}
            </button>
          </div>

          <div className="pod-r2-url">
            <code>{`${cfg.vaultKeyHex.slice(0, 12)}…${cfg.vaultKeyHex.slice(-8)}`}</code>
            <div style={{ display: "flex", gap: "6px" }}>
              <button
                type="button"
                className="pod-r2-btn"
                onClick={async () => {
                  if (await copy(cfg.vaultKeyHex)) toast(t("Master encryption key copied"));
                }}
              >
                {t("Copy Key")}
              </button>
              <button
                type="button"
                className="pod-r2-btn"
                onClick={async () => {
                  await rotateVaultKey();
                  toast(t("Master encryption key replaced"));
                }}
              >
                {t("Replace Key")}
              </button>
            </div>
          </div>
        </form>
      </Sheet>
    </div>
  );
}

export function R2Page(props: R2PageProps): ReactNode {
  const { useConfig, useStatus, useApps, useStore, actions, renderFactorySlot, go, saveConfig, rotateVaultKey, copy, toast, t } = props;
  const cfg = useConfig((c) => c);
  const status = useStatus((s) => s);
  const { form, openConfig, setSheetOpen, patchField } = useR2FormState(useStore, actions);
  const title = useApps((apps) => apps.find((a) => a.name === "podcast-r2")?.title ?? t("R2 Feed"));
  const barActions = (
    <button type="button" className="pod-r2-btn" onClick={() => openConfig(cfg)}>
      {t("Settings")}
    </button>
  );
  const plain = <PageBar title={title} picture={null} back={{ label: t("Back to Home"), go: () => go("/") }} actions={barActions} />;
  const bar =
    renderFactorySlot(
      "city.bar",
      { title, picture: { app: { icon: "p-tablet", color: "teal" } }, actions: barActions },
      { fallback: plain },
    ) ?? plain;
  const line = renderFactorySlot("city.line", {});

  return (
    <div className="frame">
      {bar}
      {line}
      <div className="pod-r2-page">
        <R2ConfigCard
          cfg={cfg}
          status={status}
          form={form}
          openConfig={openConfig}
          setSheetOpen={setSheetOpen}
          patchField={patchField}
          saveConfig={saveConfig}
          rotateVaultKey={rotateVaultKey}
          copy={copy}
          toast={toast}
          t={t}
        />
      </div>
    </div>
  );
}

export function R2HostPanel(props: R2PanelProps): ReactNode {
  const {
    useConfig,
    useStatus,
    useStore,
    actions,
    saveConfig,
    rotateVaultKey,
    pushToR2,
    copy,
    toast,
    t,
    draftId,
    draftCode,
    episodeNumber,
    showTitle,
  } = props;
  const cfg = useConfig((c) => c);
  const status = useStatus((s) => s);
  const { form, openConfig, setSheetOpen, patchField } = useR2FormState(useStore, actions);
  const owner: PodcastHostSlotOwner = {
    ...(draftId !== undefined ? { draftId } : {}),
    ...(draftCode !== undefined ? { draftCode } : {}),
    ...(episodeNumber !== undefined ? { episodeNumber } : {}),
    ...(showTitle !== undefined ? { showTitle } : {}),
  };
  return (
    <R2ConfigCard
      cfg={cfg}
      status={status}
      form={form}
      openConfig={openConfig}
      setSheetOpen={setSheetOpen}
      patchField={patchField}
      saveConfig={saveConfig}
      rotateVaultKey={rotateVaultKey}
      copy={copy}
      toast={toast}
      t={t}
      owner={owner}
      pushToR2={pushToR2}
    />
  );
}
