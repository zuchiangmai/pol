import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { useCallback, useEffect, useState } from "react";
import type { Deps } from "../deps.ts";
import { failText } from "../identity.tsx";
import { Banner, TopBar } from "../parts.tsx";
import { requestSelfCode } from "./self-flow.ts";

const t = domain("health");

type State = { s: "working" } | { s: "ok"; code: string; until: number } | { s: "fail"; code: string };

export function SelfService({ deps, device, onGot, back }: { deps: Deps; device: string; onGot: () => void; back: () => void }) {
  const [st, setSt] = useState<State>({ s: "working" });
  const [now, setNow] = useState(deps.now());
  const run = useCallback(async () => {
    if (!deps.canRegister) return setSt({ s: "fail", code: "unconfigured" });
    setSt({ s: "working" });
    const r = await requestSelfCode(deps.keys, device);
    if (!r.ok) return setSt({ s: "fail", code: r.code });
    setSt({ s: "ok", code: r.code, until: r.until });
    onGot();
  }, [deps, device, onGot]);
  useEffect(() => {
    void run();
  }, [run]);
  useEffect(() => {
    const id = setInterval(() => setNow(deps.now()), 15_000);
    return () => clearInterval(id);
  }, [deps]);

  const left = st.s === "ok" ? Math.floor((st.until - now) / 60_000) : 0;
  const expired = st.s === "ok" && left < 0;
  return (
    <div className="h-page h-self">
      <TopBar title={t("Self-Service Test")} back="page" onBack={back} />
      <p className="h-dev">{device}</p>
      {st.s === "working" ? <p className="h-note">{t("Getting a short code…")}</p> : null}
      {st.s === "fail" && st.code === "gone" ? (
        <div className="h-notice">
          <p className="h-notice-t">{t("Self-service isn’t available on this device yet.")}</p>
        </div>
      ) : null}
      {st.s === "fail" && st.code !== "gone" ? (
        <div className="h-notice">
          <p className="h-notice-t">{failText(st.code)}</p>
          {st.code !== "unconfigured" ? <Button onClick={() => void run()}>{t("Try Again")}</Button> : null}
        </div>
      ) : null}
      {st.s === "ok" ? (
        <>
          <p className="h-big">{st.code}</p>
          {expired ? (
            <div className="h-notice">
              <p className="h-notice-t">{t("This short code has expired.")}</p>
              <Button variant="primary" onClick={() => void run()}>
                {t("Get New Code")}
              </Button>
            </div>
          ) : (
            <p className="h-note">{t("Valid until {time}, {n, number} min left", { time: fmt.time(st.until), n: left })}</p>
          )}
          <section className="h-card">
            <h2>{t("What’s Next")}</h2>
            <ol className="h-steps">
              <li>{t("Enter this 6-digit number as the device’s patient ID.")}</li>
              <li>{t("Start Measuring")}</li>
              <li>{t("Results appear on the dashboard once received.")}</li>
            </ol>
          </section>
          <Banner tone="info">{t("Other people can get their own short codes on the same device at the same time.")}</Banner>
        </>
      ) : null}
    </div>
  );
}
