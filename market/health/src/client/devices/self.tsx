import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { useCallback, useEffect, useState } from "react";
import type { Deps } from "../deps.ts";
import { Banner, Failed, TopBar, Waiting } from "../parts.tsx";
import { requestSelfCode } from "./self-flow.ts";
import { failText } from "./station-parts.tsx";

const t = domain("health");

type State = { s: "working" } | { s: "ok"; code: string; until: number } | { s: "fail"; code: string };

export function SelfService({ deps, device, onGot, back }: { deps: Deps; device: string; onGot: () => void; back: () => void }) {
  const [st, setSt] = useState<State>({ s: "working" });
  const [now, setNow] = useState(deps.now());
  const run = useCallback(async () => {
    if (!deps.canRegister) return setSt({ s: "fail", code: "unconfigured" });
    setSt({ s: "working" });
    const r = await requestSelfCode(deps.keys, device).catch(() => ({ ok: false as const, code: "failed" }));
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
      <TopBar title={t("Self-Service Test")} sub={device} back="page" onBack={back} />
      {st.s === "working" ? <Waiting soon title={t("Getting a short code…")} /> : null}
      {st.s === "fail" ? (
        st.code === "gone" || st.code === "unconfigured" ? (
          <Failed title={t("Self-service isn’t available on this device yet.")} />
        ) : (
          <Failed title={failText(st.code)} retry={() => void run()} />
        )
      ) : null}
      {st.s === "ok" ? (
        <>
          {expired ? null : <p className="h-big">{st.code}</p>}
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
