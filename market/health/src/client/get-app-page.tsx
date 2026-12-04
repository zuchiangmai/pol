import { domain } from "@pol/locale/words";
import { Download, ScanLine } from "lucide-react";
import { useState } from "react";
import home from "./devices/app-home.webp";
import type { Os } from "./env.ts";
import { ANDROID_PAGE, IOS_URL } from "./get-app.ts";

const t = domain("health");

/**
 * The app's download page (`app`): both stores up front, the app's home screen behind them, and a way back to the web
 * page it came from; ticking "don't show again" before going back calls `stay`
 */
export function GetApp({
  os,
  web,
  apk,
  open,
  stay,
}: {
  os: Os;
  web: string | null;
  apk: () => Promise<string | null>;
  open: (url: string) => void;
  stay: () => void;
}) {
  const [finding, setFinding] = useState(false);
  const [quiet, setQuiet] = useState(false);
  const android = async () => {
    if (finding) return;
    setFinding(true);
    try {
      open((await apk()) ?? ANDROID_PAGE);
    } finally {
      setFinding(false);
    }
  };
  const ios = (
    <a key="ios" className="h-get-btn" data-mine={os === "ios"} href={IOS_URL} target="_blank" rel="noopener">
      <Download aria-hidden="true" />
      <span>
        <b>{t("Download for iPhone")}</b>
        <small>{t("Install TestFlight first, then tap here")}</small>
      </span>
    </a>
  );
  const droid = (
    <a
      key="android"
      className="h-get-btn"
      data-mine={os === "android"}
      href={ANDROID_PAGE}
      aria-busy={finding}
      onClick={(e) => {
        e.preventDefault();
        void android();
      }}
    >
      <Download aria-hidden="true" />
      <span>
        <b>{t("Download for Android")}</b>
        <small>{finding ? t("Finding the installer…") : t("Download the installer (APK)")}</small>
      </span>
    </a>
  );
  return (
    <div className="frame health">
      <div className="h-get">
        <div className="h-get-in">
          <div className="h-get-text">
            <p className="h-get-brand">PhysiMind</p>
            <h1>{t("Scan with the app to start a test")}</h1>
            <p className="h-get-sub">
              {t("Once the app is installed, tap")}
              <ScanLine aria-label={t("Scan")} className="h-get-inline" />
              {t(" at the top right of its home screen and scan the QR code on the device.")}
            </p>
            <div className="h-get-btns">{os === "android" ? [droid, ios] : [ios, droid]}</div>
            {web ? (
              <div className="h-get-stay">
                <a
                  className="h-get-web"
                  href={web}
                  onClick={() => {
                    if (quiet) stay();
                  }}
                >
                  {t("Continue on the web")}
                </a>
                <label className="h-get-quiet">
                  <input type="checkbox" checked={quiet} onChange={(e) => setQuiet(e.currentTarget.checked)} />
                  {t("Don't show this again")}
                </label>
              </div>
            ) : null}
          </div>
          <figure className="h-get-shot" aria-hidden="true">
            <img src={home} alt="" />
            <span className="h-get-ring" />
          </figure>
        </div>
      </div>
    </div>
  );
}
