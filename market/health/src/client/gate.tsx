import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { useState } from "react";
import { type Env, escapeUrls } from "./env.ts";

const t = domain("health");
const tOs = domain("os");

export function InAppGate({
  env,
  href,
  leave,
  copy,
}: {
  env: Extract<Env, { kind: "inapp" | "framed" }>;
  href: string;
  leave: (url: string) => void;
  copy: (text: string) => Promise<boolean>;
}) {
  const [copied, setCopied] = useState<boolean | null>(null);
  const urls = escapeUrls(href);
  const framed = env.kind === "framed";
  const jump = !framed && !env.menu && (env.os === "android" || env.os === "ios");
  return (
    <div className="frame health">
      <div className="h-gate">
        {!framed && env.menu ? (
          <div className="h-gate-arrow" aria-hidden="true">
            <svg
              aria-hidden="true"
              viewBox="0 0 80 80"
              fill="none"
              stroke="currentColor"
              strokeWidth="4"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M12 72 C 20 36, 40 18, 66 12" />
              <path d="M50 8 L 66 12 L 58 26" />
            </svg>
          </div>
        ) : null}
        <h1>{t("Open this page in a browser.")}</h1>
        <p className="h-help">{t("Health data is stored only in the browser that opens it. Opening it here keeps a separate copy.")}</p>
        {!framed && env.menu ? (
          <p className="h-gate-step">
            {env.os === "ios"
              ? t("Select ··· in the top-right corner and choose “Open in Safari”.")
              : t("Select ··· in the top-right corner and choose “Open in Browser”.")}
          </p>
        ) : null}
        <div className="h-gate-act">
          {framed ? (
            <a className="h-gate-open" href={urls.copy} target="_blank" rel="noopener noreferrer">
              {tOs("Open in Browser")}
            </a>
          ) : jump ? (
            <Button variant="primary" onClick={() => leave(env.os === "android" ? urls.android : urls.ios)}>
              {env.os === "android" ? t("Open in Chrome") : t("Open in Safari")}
            </Button>
          ) : null}
          <Button variant={framed || jump || env.menu ? "secondary" : "primary"} onClick={() => void copy(urls.copy).then(setCopied)}>
            {t("Copy Link")}
          </Button>
        </div>
        {!framed && env.app === null ? (
          <Button variant="ghost" onClick={() => leave(urls.page)}>
            {t("Open Here Anyway")}
          </Button>
        ) : null}
        {copied === true ? <p className="h-ok">{t("Copied. Paste it into your phone’s browser.")}</p> : null}
        {copied === false ? <p className="h-m h-gate-url">{urls.copy}</p> : null}
      </div>
    </div>
  );
}
