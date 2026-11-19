/* 自助检测页：`/health/d/<设备>`。显示短码、到期时刻和三步指引；之后 1 小时内每 30 秒留意新结果（由 app.tsx 的轮询加速）。
   gone → 此设备暂不开放自助；unknown 在 self-flow 里已经重新登记再试过一次。 */
import { useCallback, useEffect, useState } from "react";
import { domain, fmt } from "../../v02/lib/i18n.js";
import { Button } from "../../v02/ui/button";
import type { Deps } from "./deps.ts";
import { failText } from "./identity.tsx";
import { Banner, TopBar } from "./parts.tsx";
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
      <TopBar
        title={t("自助检测")}
        back="page"
        onBack={back}
        right={
          <Button variant="ghost" onClick={back}>
            {t("关闭")}
          </Button>
        }
      />
      <p className="h-dev">{device}</p>
      {st.s === "working" ? <p className="h-note">{t("正在获取短码…")}</p> : null}
      {st.s === "fail" && st.code === "gone" ? (
        <div className="h-notice">
          <p className="h-notice-t">{t("此设备暂不开放自助")}</p>
        </div>
      ) : null}
      {st.s === "fail" && st.code !== "gone" ? (
        <div className="h-notice">
          <p className="h-notice-t">{failText(st.code)}</p>
          {st.code !== "unconfigured" ? <Button onClick={() => void run()}>{t("重试")}</Button> : null}
        </div>
      ) : null}
      {st.s === "ok" ? (
        <>
          <p className="h-big">{st.code}</p>
          {expired ? (
            <div className="h-notice">
              <p className="h-notice-t">{t("短码已过期")}</p>
              <Button variant="primary" onClick={() => void run()}>
                {t("重新获取")}
              </Button>
            </div>
          ) : (
            <p className="h-note">{t("有效至 {time}，剩余 {n, number} 分钟", { time: fmt.time(st.until), n: left })}</p>
          )}
          <section className="h-card">
            <h2>{t("接下来")}</h2>
            <ol className="h-steps">
              <li>{t("将这 6 位数填入设备的患者编号")}</li>
              <li>{t("开始测量")}</li>
              <li>{t("结果收到后会出现在看板")}</li>
            </ol>
          </section>
          <Banner tone="info">{t("同一台设备上，其他人可同时领取各自的短码")}</Banner>
        </>
      ) : null}
    </div>
  );
}
