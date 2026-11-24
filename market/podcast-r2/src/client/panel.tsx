// Pure-props React panel injected by `@pol-market/podcast-r2` into the
// `podcast.host` slot declared by `@pol-market/podcast`.

import type { EntryProps, Source } from "@pol/ui";
import { Sheet } from "@pol/ui-kit/sheet";
import type { PodcastHostSlotOwner } from "@pol-market/podcast";
import { type FormEvent, type ReactNode, useState } from "react";
import type { R2BucketConfig, R2ConfigInput } from "../model.ts";
import "./r2.css";

export interface R2PushStatus {
  readonly busy: boolean;
  readonly step: string;
}

export interface R2Face {
  readonly hooks: {
    readonly config: Source<R2BucketConfig>;
    readonly status: Source<R2PushStatus>;
  };
  saveConfig(input: R2ConfigInput): Promise<R2BucketConfig>;
  rotateVaultKey(): Promise<string>;
  pushToR2(owner: PodcastHostSlotOwner): Promise<{ readonly feedUrl: string; readonly encryptedTracks: number }>;
  copy(text: string): Promise<boolean>;
}

export type R2PanelProps = EntryProps<"podcast.host", R2Face, never, "podcast-r2">;

export function R2HostPanel(props: R2PanelProps): ReactNode {
  const {
    useConfig,
    useStatus,
    saveConfig,
    rotateVaultKey,
    pushToR2,
    copy,
    toast,
    t,
    show,
    activeDraft,
    episodes,
    compiled,
    compileForBaseUrl,
    renderMasterAudio,
    readStemBytes,
    onExternalPublished,
  } = props;

  const cfg = useConfig((c) => c);
  const status = useStatus((s) => s);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [endpoint, setEndpoint] = useState("");
  const [bucket, setBucket] = useState("podcast");
  const [region, setRegion] = useState("auto");
  const [accessKeyId, setAccessKeyId] = useState("");
  const [secretAccessKey, setSecretAccessKey] = useState("");
  const [publicBaseUrl, setPublicBaseUrl] = useState("");
  const [encryptVault, setEncryptVault] = useState(true);

  const ready = Boolean(cfg.endpoint && cfg.bucket && cfg.accessKeyId && cfg.secretAccessKey && cfg.publicBaseUrl);
  const feedUrl = cfg.publicBaseUrl ? `${cfg.publicBaseUrl.replace(/\/+$/, "")}/feed.xml` : "";

  const openConfigSheet = (): void => {
    setEndpoint(cfg.endpoint);
    setBucket(cfg.bucket || "podcast");
    setRegion(cfg.region || "auto");
    setAccessKeyId(cfg.accessKeyId);
    setSecretAccessKey(cfg.secretAccessKey);
    setPublicBaseUrl(cfg.publicBaseUrl);
    setEncryptVault(cfg.encryptVault);
    setSheetOpen(true);
  };

  const handleSave = async (e?: FormEvent): Promise<void> => {
    e?.preventDefault();
    try {
      await saveConfig({
        endpoint,
        bucket,
        region,
        accessKeyId,
        secretAccessKey,
        publicBaseUrl,
        encryptVault,
      });
      setSheetOpen(false);
      toast(t("已保存 R2 配置"));
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), true);
    }
  };

  const handlePush = async (): Promise<void> => {
    if (!ready) {
      openConfigSheet();
      return;
    }
    try {
      const res = await pushToR2({
        show,
        activeDraft,
        episodes,
        compiled,
        compileForBaseUrl,
        renderMasterAudio,
        readStemBytes,
        onExternalPublished,
      });
      toast(res.encryptedTracks > 0 ? `${t("已推送 RSS 与加密母带")} (${res.encryptedTracks})` : t("已推送至 R2 订阅源"));
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), true);
    }
  };

  return (
    <div className="pod-r2-box">
      <div className="pod-r2-hd">
        <span className="pod-r2-title">
          <i className={`pod-r2-dot ${ready ? "ready" : ""}`} />
          <span>{t("R2 订阅源")}</span>
        </span>
        <button type="button" className="pod-r2-btn" onClick={openConfigSheet}>
          {t("设置")}
        </button>
      </div>

      {feedUrl ? (
        <div className="pod-r2-url">
          <code>{feedUrl}</code>
          <button
            type="button"
            className="pod-r2-btn"
            onClick={async () => {
              if (await copy(feedUrl)) toast(t("已复制 RSS 地址"));
            }}
          >
            {t("复制")}
          </button>
        </div>
      ) : (
        <span style={{ color: "var(--ui-muted)" }}>{t("自带 S3 / R2 托管公开 RSS，分轨母带端到端加密备份")}</span>
      )}

      <div className="pod-r2-actions">
        <span style={{ fontSize: "11.5px", color: "var(--ui-muted)" }}>
          {status.busy ? status.step : cfg.encryptVault ? t("AES-256 母带加密已开") : t("仅推送公开 RSS")}
        </span>
        <button type="button" className="pod-r2-btn primary" disabled={status.busy || !activeDraft} onClick={handlePush}>
          {status.busy ? t("推送中…") : ready ? t("推送至 R2") : t("配置 R2")}
        </button>
      </div>

      <Sheet
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        title={t("S3 / Cloudflare R2 设置")}
        closeLabel={t("关闭")}
        actions={
          <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end" }}>
            <button type="button" className="pod-r2-btn" onClick={() => setSheetOpen(false)}>
              {t("取消")}
            </button>
            <button type="button" className="pod-r2-btn primary" onClick={() => void handleSave()}>
              {t("保存")}
            </button>
          </div>
        }
      >
        <form onSubmit={(e) => void handleSave(e)} style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
          <label className="pod-r2-field">
            <span>{t("S3 接口地址")}</span>
            <input
              type="url"
              className="pod-r2-input"
              placeholder="https://<account>.r2.cloudflarestorage.com"
              value={endpoint}
              onChange={(e) => setEndpoint(e.target.value)}
            />
          </label>
          <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: "8px" }}>
            <label className="pod-r2-field">
              <span>{t("存储桶")}</span>
              <input type="text" className="pod-r2-input" value={bucket} onChange={(e) => setBucket(e.target.value)} />
            </label>
            <label className="pod-r2-field">
              <span>{t("区域")}</span>
              <input type="text" className="pod-r2-input" value={region} onChange={(e) => setRegion(e.target.value)} />
            </label>
          </div>
          <label className="pod-r2-field">
            <span>{t("访问密钥 ID")}</span>
            <input type="text" className="pod-r2-input" value={accessKeyId} onChange={(e) => setAccessKeyId(e.target.value)} />
          </label>
          <label className="pod-r2-field">
            <span>{t("访问密钥 Secret")}</span>
            <input type="password" className="pod-r2-input" value={secretAccessKey} onChange={(e) => setSecretAccessKey(e.target.value)} />
          </label>
          <label className="pod-r2-field">
            <span>{t("公开访问域名")}</span>
            <input
              type="url"
              className="pod-r2-input"
              placeholder="https://pod.example.com"
              value={publicBaseUrl}
              onChange={(e) => setPublicBaseUrl(e.target.value)}
            />
          </label>

          <div className="pod-r2-switch">
            <span>{t("分轨母带端到端加密备份")}</span>
            <button
              type="button"
              role="switch"
              aria-checked={encryptVault}
              className="pod-r2-btn"
              onClick={() => setEncryptVault((v) => !v)}
            >
              {encryptVault ? t("开启") : t("关闭")}
            </button>
          </div>

          <div className="pod-r2-url">
            <code>{`${cfg.vaultKeyHex.slice(0, 12)}…${cfg.vaultKeyHex.slice(-8)}`}</code>
            <div style={{ display: "flex", gap: "6px" }}>
              <button
                type="button"
                className="pod-r2-btn"
                onClick={async () => {
                  if (await copy(cfg.vaultKeyHex)) toast(t("已复制加密主密钥"));
                }}
              >
                {t("复制密钥")}
              </button>
              <button
                type="button"
                className="pod-r2-btn"
                onClick={async () => {
                  await rotateVaultKey();
                  toast(t("已轮换加密主密钥"));
                }}
              >
                {t("轮换")}
              </button>
            </div>
          </div>
        </form>
      </Sheet>
    </div>
  );
}
