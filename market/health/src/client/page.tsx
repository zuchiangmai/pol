// 健康's page: given the plugin's sources as hooks (face.ts) and the standard kit, it draws the app (app.tsx) once
// the wiring is made (wire.ts, in the plugin's apply). Before that it checks `p.env` (computed in apply): in an
// app's built-in browser it only asks the person to open it in a browser, and nothing is made. The page is drawn in
// V0.2's box (.ui-root.v02, the base styles health's parts are drawn with).

import { Button } from "@pol/ui-kit/button";
import { type ReactNode, useMemo, useState } from "react";
import { HealthApp } from "./app.tsx";
import type { HealthProps, Live } from "./face.ts";
import { InAppGate } from "./gate.tsx";
import "./health.css";
import { LiveCtx } from "./parts.tsx";

export function HealthPage(p: HealthProps): ReactNode {
  if (p.env.kind === "inapp")
    return (
      <div className="ui-root v02">
        <InAppGate env={p.env} href={p.href()} leave={p.leave} copy={p.copy} />
      </div>
    );
  return <Wired p={p} />;
}

function Wired({ p }: { p: HealthProps }): ReactNode {
  const { t } = p;
  const wiring = p.useWiring((w) => w);
  const [tried, setTried] = useState(false);
  const live: Live = useMemo(
    () => ({ useDb: p.useDb, useInbox: p.useInbox, useScan: p.useScan, useTake: p.useTake, useApple: p.useApple, useLan: p.useLan }),
    [p.useDb, p.useInbox, p.useScan, p.useTake, p.useApple, p.useLan],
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
                if (tried) p.reload();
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
  /* The words are taken when drawn: a new language draws the page afresh until all child components take `t` via props */
  return (
    <div className="ui-root v02" key={String(p.t("健康"))}>
      {body}
    </div>
  );
}
