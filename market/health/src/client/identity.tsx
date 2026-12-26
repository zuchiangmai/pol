import { domain } from "@pol/locale/words";
import { useCallback, useEffect, useState } from "react";
import { Bar } from "./bones.tsx";
import type { Deps } from "./deps.ts";
import { Bones } from "./loading/dots.tsx";
import { Banner, Failed, QrBox, TopBar, Waiting } from "./parts.tsx";

const t = domain("health");

type State = { s: "working" } | { s: "ok"; svg: string } | { s: "fail"; code: string };

const failText = (code: string): string => {
  switch (code) {
    case "network":
      return t("Can’t reach the service desk. Check your network and try again.");
    case "denied":
      return t("Couldn’t confirm this device’s identity. Reload the page and try again.");
    case "unconfigured":
      return t("This version can’t connect to the service desk.");
    case "clock":
      return t("This device’s clock is off. Correct it and try again.");
    case "slow":
      return t("Too many requests. Try again later.");
    default:
      return t("Couldn’t register. Try again later.");
  }
};

export function Identity({ deps, onShown, back }: { deps: Deps; onShown: () => void; back: () => void }) {
  const [st, setSt] = useState<State>({ s: "working" });
  const run = useCallback(async () => {
    if (!deps.canRegister) return setSt({ s: "fail", code: "unconfigured" });
    setSt({ s: "working" });
    try {
      const r = await deps.keys.identityCode();
      if (!r.ok) return setSt({ s: "fail", code: r.code });
      setSt({ s: "ok", svg: await deps.qr(r.text) });
    } catch {
      return setSt({ s: "fail", code: "server" });
    }
    onShown();
  }, [deps, onShown]);
  useEffect(() => {
    void run();
  }, [run]);

  return (
    <div className="h-page h-id">
      <TopBar title={t("Identity code")} back="page" onBack={back} />
      {st.s === "working" ? (
        <div className="h-qr h-qr-wait">
          <Waiting title={t("Registering…")} />
        </div>
      ) : null}
      {st.s === "fail" ? <Failed title={failText(st.code)} {...(st.code === "unconfigured" ? {} : { retry: () => void run() })} /> : null}
      {st.s === "ok" ? (
        <>
          <QrBox svg={st.svg} label={t("Identity code")} />
          <Banner tone="ok">{t("Ready to show to staff")}</Banner>
        </>
      ) : st.s === "working" ? (
        <Bones inline>
          <Bar h={45} />
        </Bones>
      ) : null}
      <section className="h-card">
        <h2>{t("Data Storage")}</h2>
        <p className="h-help">{t("Your health data is stored only on this device.")}</p>
        <p className="h-help">
          {t(
            "Results are encrypted and kept on the server for 7 days. Only you can decrypt them. They arrive automatically when you open PhysiMind.",
          )}
        </p>
      </section>
      <p className="h-note">
        {t(
          "When you switch phones, open PhysiMind → More → Connect Another Device → Show Connection Code on the new phone, then scan it with the old phone. The new phone then uses the same identity code.",
        )}
      </p>
    </div>
  );
}
