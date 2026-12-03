import { recordSlug } from "@pol/app-kit";
import type { EchoProviderId } from "@pol/contract/svc/echo";
import { fmt } from "@pol/ui/helpers";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useEffect, useState } from "react";
import type { EchoEventReport } from "../model.ts";
import { echoCodeMap } from "./event.tsx";
import type { EchoProps, ShareCardRatio } from "./face.ts";
import { PROVIDER_CATALOG } from "./lib/ev.ts";

export function ShareSheet(props: EchoProps & { readonly report: EchoEventReport }): ReactNode {
  const { useEcho, shareCard, go, t, report } = props;
  const codes = useEcho((s) => echoCodeMap(s));
  const closeHref = `/echo/e/${recordSlug(report.event.id, report.event.title, codes)}`;

  const [ratio, setRatio] = useState<ShareCardRatio>("card");
  const [dataUrl, setDataUrl] = useState<string>("");
  const [err, setErr] = useState<string>("");

  useEffect(() => {
    let cancelled = false;
    setDataUrl("");
    setErr("");
    void shareCard(report, ratio)
      .then((url) => {
        if (!cancelled) setDataUrl(url);
      })
      .catch((e: unknown) => {
        if (!cancelled) setErr(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [report, ratio, shareCard]);

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) go(closeHref);
      }}
      title={t("分享传播复盘卡")}
      description={t("静态图片不含待确认内容，亦不设排名；可直接保存发送。")}
      closeLabel={t("关闭")}
      {...(err ? { error: err } : {})}
      actions={
        <div className="ec-sheet-foot">
          {dataUrl ? (
            <a className="ec-btn primary" href={dataUrl} download={`echo-${report.event.id.replace(/[^a-zA-Z0-9_-]/g, "_")}-${ratio}.png`}>
              {t("下载 PNG 图片")}
            </a>
          ) : null}
        </div>
      }
    >
      <div className="ec-share-body">
        <div className="ec-seg">
          <button type="button" className={`ec-seg-btn${ratio === "card" ? " on" : ""}`} onClick={() => setRatio("card")}>
            {t("竖版海报 (9:16)")}
          </button>
          <button type="button" className={`ec-seg-btn${ratio === "og" ? " on" : ""}`} onClick={() => setRatio("og")}>
            {t("横版外链卡 (1200×630)")}
          </button>
        </div>

        <div className="ec-share-preview">
          {dataUrl ? (
            <img src={dataUrl} alt={report.event.title} className={`ec-share-img ${ratio}`} />
          ) : (
            <p className="ec-muted">{t("正在绘制卡片…")}</p>
          )}
        </div>
      </div>
    </Sheet>
  );
}

export function SettingsSheet(props: EchoProps): ReactNode {
  const { useEcho, setProviderKey, saveCaps, refreshService, go, toast, t } = props;
  const svc = useEcho((s) => s.service);
  const svcAvailable = useEcho((s) => s.echoServiceAvailable);

  const [runCap, setRunCap] = useState<number>(svc?.caps.run ?? 40);
  const [monthCap, setMonthCap] = useState<number>(svc?.caps.month ?? 400);
  const [editingProvider, setEditingProvider] = useState<EchoProviderId | null>(null);
  const [keyInput, setKeyInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    void refreshService();
  }, [refreshService]);

  useEffect(() => {
    if (svc) {
      setRunCap(svc.caps.run);
      setMonthCap(svc.caps.month);
    }
  }, [svc]);

  const statusMap = new Map((svc?.providers ?? []).map((p) => [p.id, p]));

  const onSaveQuota = (): void => {
    setBusy(true);
    setErr("");
    void saveCaps(runCap, monthCap)
      .then(() => toast(t("已更新检索调用额度上限")))
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false));
  };

  const onSaveKey = (providerId: EchoProviderId, value: string): void => {
    setBusy(true);
    setErr("");
    void setProviderKey(providerId, value)
      .then(() => {
        setEditingProvider(null);
        setKeyInput("");
        toast(value ? t("已保存渠道钥匙") : t("已清除本城自定义钥匙"));
      })
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false));
  };

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) {
          if (props.up) props.up("/echo");
          else go("/echo");
        }
      }}
      title={t("回声检索渠道与配额设置")}
      description={t("钥匙仅加密保存在城邦主机上，绝不下发至浏览器。开放免钥渠道无需配置即可使用。")}
      closeLabel={t("关闭")}
      {...(err ? { error: err } : {})}
      className="ec-sheet-wide"
    >
      {!svcAvailable ? (
        <p className="ec-empty">{t("当前主机未启用 @pol/svc-echo 服务；城内反链与手工贴链功能仍可正常使用。")}</p>
      ) : (
        <div className="ec-settings">
          <section className="ec-settings-sec">
            <h4>{t("检索调用硬上限")}</h4>
            <p className="ec-muted-line">
              {t("本月已用 {u} 次计费接口调用（免钥开放接口不计入月度配额）。", {
                u: fmt.number(svc?.usage.calls ?? 0),
              })}
            </p>
            <div className="ec-form-row">
              <label className="ec-field">
                <span>{t("单场每次检索上限")}</span>
                <input
                  type="number"
                  className="ec-input"
                  min={1}
                  max={500}
                  value={runCap}
                  onChange={(ev) => setRunCap(Math.max(1, Number(ev.target.value) || 1))}
                />
              </label>
              <label className="ec-field">
                <span>{t("全城每月总调用上限")}</span>
                <input
                  type="number"
                  className="ec-input"
                  min={1}
                  max={50000}
                  value={monthCap}
                  onChange={(ev) => setMonthCap(Math.max(1, Number(ev.target.value) || 1))}
                />
              </label>
            </div>
            <button type="button" className="ec-btn" disabled={busy} onClick={onSaveQuota}>
              {t("保存配额设置")}
            </button>
          </section>

          <section className="ec-settings-sec">
            <h4>{t("多渠道 API 钥匙配置")}</h4>
            <p className="ec-muted-line">
              {t(
                "城邦的所有第三方服务商钥匙（含 AI 模型、搜索源与 Farcaster Neynar）现已统一归口至大使馆配置中心；你也可以在此直接快捷更新。",
              )}{" "}
              <a
                className="ec-link"
                href="/embassy/providers"
                onClick={(ev) => {
                  ev.preventDefault();
                  go("/embassy/providers");
                }}
              >
                {t("前往大使馆 · 第三方服务 →")}
              </a>
            </p>
            <div className="ec-provider-list">
              {PROVIDER_CATALOG.map((meta) => {
                const st = statusMap.get(meta.id);
                const isEditing = editingProvider === meta.id;
                const badgeClass = st?.status === "ok" ? "ok" : st?.status === "invalid" ? "bad" : "off";
                const badgeText =
                  st?.status === "ok"
                    ? st.from === "city"
                      ? t("已配置（本城）")
                      : t("已就绪（主机环境）")
                    : st?.status === "invalid"
                      ? t("钥匙失效")
                      : t("未配置");

                return (
                  <div key={meta.id} className="ec-provider-row">
                    <div className="ec-provider-info">
                      <div className="ec-provider-head">
                        <strong>{t(meta.label)}</strong>
                        <span className={`ec-status-pill ${badgeClass}`}>{badgeText}</span>
                      </div>
                      <span className="ec-muted">{t(meta.covers)}</span>
                    </div>

                    {isEditing ? (
                      <div className="ec-provider-edit">
                        <input
                          type="password"
                          className="ec-input"
                          value={keyInput}
                          onChange={(ev) => setKeyInput(ev.target.value)}
                          placeholder={`${meta.envHint}…`}
                        />
                        <button
                          type="button"
                          className="ec-btn small primary"
                          disabled={busy || keyInput.trim() === ""}
                          onClick={() => onSaveKey(meta.id, keyInput.trim())}
                        >
                          {t("保存")}
                        </button>
                        {st?.from === "city" ? (
                          <button type="button" className="ec-btn small" disabled={busy} onClick={() => onSaveKey(meta.id, "")}>
                            {t("清除")}
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="ec-btn small"
                          onClick={() => {
                            setEditingProvider(null);
                            setKeyInput("");
                          }}
                        >
                          {t("取消")}
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="ec-btn small"
                        onClick={() => {
                          setEditingProvider(meta.id);
                          setKeyInput("");
                        }}
                      >
                        {st?.status === "ok" ? t("更换") : t("配置钥匙")}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      )}
    </Sheet>
  );
}
