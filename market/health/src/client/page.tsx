// 健康's page: given the plugin's sources as hooks (face.ts) and the standard kit, it draws the app (app.tsx) once
// the wiring is made (wire.ts, in the plugin's apply). Before that it looks at where it is opened (env.ts): in an
// app's built-in browser it only asks the person to open it in a browser, and nothing is made. The page is drawn in
// V0.2's box (.ui-root.v02, the base styles health's parts are drawn with), and afresh when the words change.

import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { HealthApp } from "./app.tsx";
import { envOf } from "./env.ts";
import type { HealthProps, Live } from "./face.ts";
import { InAppGate } from "./gate.tsx";
import "./health.css";
import { writeClip } from "./lib/clip.ts";
import { LiveCtx } from "./parts.tsx";

const t = domain("health");

const standalone = (): boolean =>
  (typeof matchMedia === "function" && matchMedia("(display-mode: standalone)").matches) ||
  (navigator as { standalone?: boolean }).standalone === true;

export function HealthPage(p: HealthProps): ReactNode {
  const env = useMemo(() => envOf(navigator.userAgent, { standalone: standalone(), search: location.search }), []);
  if (env.kind === "inapp")
    return (
      <div className="ui-root v02">
        <InAppGate env={env} href={location.href} leave={(url) => location.assign(url)} copy={writeClip} />
      </div>
    );
  return <Wired p={p} />;
}

function Wired({ p }: { p: HealthProps }): ReactNode {
  const wiring = p.useWiring((w) => w);
  const [tried, setTried] = useState(false);
  /* 从我们自己的跳转链接进来的：把 via=escape 从地址栏拿掉，免得被复制到别处后跳过检查 */
  useEffect(() => {
    if (!new URLSearchParams(location.search).has("via")) return;
    const u = new URL(location.href);
    u.searchParams.delete("via");
    history.replaceState(history.state, "", u.pathname + u.search + u.hash);
  }, []);
  const switcher = p.renderFactorySlot("city.switcher", {
    title: p.t("PhysiMind"),
    picture: { app: { icon: "p-health", color: "rose" } },
    named: false,
  });
  const live: Live = useMemo(
    () => ({
      useDb: p.useDb,
      useInbox: p.useInbox,
      useScan: p.useScan,
      useTake: p.useTake,
      useApple: p.useApple,
      useLan: p.useLan,
      switcher,
    }),
    [p.useDb, p.useInbox, p.useScan, p.useTake, p.useApple, p.useLan, switcher],
  );
  let body: ReactNode;
  if (wiring.k === "ready")
    body = (
      <LiveCtx.Provider value={live}>
        <HealthApp sub={p.sub ?? ""} deps={wiring.deps} live={live} take={p.take} />
      </LiveCtx.Provider>
    );
  else
    body = (
      <div className="frame health">
        {wiring.k === "failed" ? (
          <div className="h-gate">
            <p className="h-note">{t("打开失败，请检查网络后重试")}</p>
            {/* 第一次失败先原地再试；再失败就整页刷新（有的浏览器会记住加载失败的模块） */}
            <Button
              onClick={() => {
                if (tried) location.reload();
                else {
                  setTried(true);
                  p.rewire();
                }
              }}
            >
              {t("重试")}
            </Button>
          </div>
        ) : (
          <p className="h-note">{t("正在打开…")}</p>
        )}
      </div>
    );
  /* The words are taken when drawn: a new language draws the page afresh */
  return (
    <div className="ui-root v02" key={String(p.t("PhysiMind"))}>
      {body}
    </div>
  );
}
