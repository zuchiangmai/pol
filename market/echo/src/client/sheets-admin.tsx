import { recordSlug } from "@pol/app-kit";
import type { EchoProviderId } from "@pol/contract/svc/echo";
import { fmt } from "@pol/ui/helpers";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useEffect, useState } from "react";
import type { EchoEventReport } from "../model.ts";
import { echoCodeMap } from "./event.tsx";
import { PROVIDER_CATALOG } from "./lib/ev.ts";
import type { EchoProps, ShareCardRatio } from "./page.tsx";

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
      title={t("Share Recap Card")}
      description={t("The image leaves out unconfirmed items and has no rankings. You can save and send it as is.")}
      closeLabel={t("Close")}
      {...(err ? { error: err } : {})}
      actions={
        <div className="ec-sheet-foot">
          {dataUrl ? (
            <a className="ec-btn primary" href={dataUrl} download={`echo-${report.event.id.replace(/[^a-zA-Z0-9_-]/g, "_")}-${ratio}.png`}>
              {t("Download PNG")}
            </a>
          ) : null}
        </div>
      }
    >
      <div className="ec-share-body">
        <div className="ec-seg">
          <button type="button" className={`ec-seg-btn${ratio === "card" ? " on" : ""}`} onClick={() => setRatio("card")}>
            {t("Portrait poster (9:16)")}
          </button>
          <button type="button" className={`ec-seg-btn${ratio === "og" ? " on" : ""}`} onClick={() => setRatio("og")}>
            {t("Landscape card (1200×630)")}
          </button>
        </div>

        <div className="ec-share-preview">
          {dataUrl ? (
            <img src={dataUrl} alt={report.event.title} className={`ec-share-img ${ratio}`} />
          ) : (
            <p className="ec-muted">{t("Drawing card…")}</p>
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

  const [prevSvc, setPrevSvc] = useState(svc);
  const [runCap, setRunCap] = useState<number>(svc?.caps.run ?? 40);
  const [monthCap, setMonthCap] = useState<number>(svc?.caps.month ?? 400);
  if (svc !== prevSvc) {
    setPrevSvc(svc);
    if (svc) {
      setRunCap(svc.caps.run);
      setMonthCap(svc.caps.month);
    }
  }
  const [editingProvider, setEditingProvider] = useState<EchoProviderId | null>(null);
  const [keyInput, setKeyInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    void refreshService();
  }, [refreshService]);

  const statusMap = new Map((svc?.providers ?? []).map((p) => [p.id, p]));

  const onSaveQuota = (): void => {
    setBusy(true);
    setErr("");
    void saveCaps(runCap, monthCap)
      .then(() => toast(t("Call limits updated")))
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
        toast(value ? t("Key saved") : t("This city’s custom key cleared"));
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
      title={t("Search Channels and Limits")}
      description={t(
        "Keys are stored encrypted on this city’s server only and are never sent to browsers. Free channels work without a key.",
      )}
      closeLabel={t("Close")}
      {...(err ? { error: err } : {})}
      className="ec-sheet-wide"
    >
      {!svcAvailable ? (
        <p className="ec-empty">
          {t("Echo search isn’t running on this server. Links within the city and links added by hand still work.")}
        </p>
      ) : (
        <div className="ec-settings">
          <section className="ec-settings-sec">
            <h4>{t("Call Limits")}</h4>
            <p className="ec-muted-line">
              {t("{u} paid calls used this month. Free channels don’t count toward the monthly limit.", {
                u: fmt.number(svc?.usage.calls ?? 0),
              })}
            </p>
            <div className="ec-form-row">
              <label className="ec-field">
                <span>{t("Call limit per search for each event")}</span>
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
                <span>{t("Monthly call limit for the city")}</span>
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
              {t("Save Limits")}
            </button>
          </section>

          <section className="ec-settings-sec">
            <h4>{t("API Keys for Channels")}</h4>
            <p className="ec-muted-line">
              {t(
                "All city third-party provider keys (AI models, web search, and Farcaster Neynar) are now unified in Embassy Configuration; you can also quick-update them here.",
              )}{" "}
              <a
                className="ec-link"
                href="/embassy/providers"
                onClick={(ev) => {
                  ev.preventDefault();
                  go("/embassy/providers");
                }}
              >
                {t("Open Embassy · Third-Party Providers →")}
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
                      ? t("Set up (this city)")
                      : t("Ready (set on the server)")
                    : st?.status === "invalid"
                      ? t("Key no longer works")
                      : t("Not set up");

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
                          {t("Save")}
                        </button>
                        {st?.from === "city" ? (
                          <button type="button" className="ec-btn small" disabled={busy} onClick={() => onSaveKey(meta.id, "")}>
                            {t("Clear")}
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
                          {t("Cancel")}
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
                        {st?.status === "ok" ? t("Change") : t("Set Up Key")}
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
