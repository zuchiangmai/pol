/* 在 App 内置的网页里打开健康时（微信、QQ、Instagram……，见 env.ts）：整屏请用户换到手机浏览器，不建依赖、不开库。
   国内 App 都封了程序跳转，只能指着右上角「···」请用户手动选「在浏览器打开」；别的 App 给一个按钮直接跳
   （Android 用 Chrome 的 intent，iPhone 用 x-safari-https）；都有「复制链接」保底。 */

import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { useState } from "react";
import { type Env, escapeUrls } from "./env.ts";

const t = domain("health");

export function InAppGate({
  env,
  href,
  leave,
  copy,
}: {
  env: Extract<Env, { kind: "inapp" }>;
  href: string;
  leave: (url: string) => void;
  copy: (text: string) => Promise<boolean>;
}) {
  const [copied, setCopied] = useState<boolean | null>(null);
  const urls = escapeUrls(href);
  const jump = !env.menu && (env.os === "android" || env.os === "ios");
  return (
    <div className="frame health">
      <div className="h-gate">
        {env.menu ? (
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
        <h1>{t("请在浏览器中打开")}</h1>
        <p className="h-help">{t("健康数据只保存在打开它的浏览器里，在这里打开会另存一份")}</p>
        {env.menu ? (
          <p className="h-gate-step">
            {env.os === "ios" ? t("点右上角 ···，选择「在 Safari 中打开」") : t("点右上角 ···，选择「在浏览器打开」")}
          </p>
        ) : null}
        <div className="h-gate-act">
          {jump ? (
            <Button variant="primary" onClick={() => leave(env.os === "android" ? urls.android : urls.ios)}>
              {env.os === "android" ? t("用 Chrome 打开") : t("用 Safari 打开")}
            </Button>
          ) : null}
          <Button variant={jump || env.menu ? "secondary" : "primary"} onClick={() => void copy(urls.copy).then(setCopied)}>
            {t("复制链接")}
          </Button>
        </div>
        {/* 认不出是哪个 App 的 Android 网页：也可能是基于系统网页组件的浏览器，让用户自己决定留下 */}
        {env.app === null ? (
          <Button variant="ghost" onClick={() => leave(urls.page)}>
            {t("仍在此打开")}
          </Button>
        ) : null}
        {copied === true ? <p className="h-ok">{t("已复制，请粘贴到手机浏览器打开")}</p> : null}
        {copied === false ? <p className="h-m h-gate-url">{urls.copy}</p> : null}
      </div>
    </div>
  );
}
