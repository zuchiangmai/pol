import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { useCallback, useEffect, useState } from "react";
import type { Deps } from "./deps.ts";
import { Banner, QrBox, TopBar } from "./parts.tsx";

const t = domain("health");

type State = { s: "working" } | { s: "ok"; svg: string } | { s: "fail"; code: string };

/** 失败码 → 一句话 */
export const failText = (code: string): string => {
  switch (code) {
    case "network":
      return t("无法连接服务台");
    case "denied":
    case "unconfigured":
      return t("请先登录你的身份");
    case "clock":
      return t("设备时间有偏差，请校正后重试");
    case "slow":
      return t("操作过于频繁，请稍后重试");
    default:
      return t("登记失败，请稍后重试");
  }
};

export function Identity({ deps, onShown, back }: { deps: Deps; onShown: () => void; back: () => void }) {
  const [st, setSt] = useState<State>({ s: "working" });
  const run = useCallback(async () => {
    if (!deps.canRegister) return setSt({ s: "fail", code: "unconfigured" });
    setSt({ s: "working" });
    const r = await deps.keys.identityCode();
    if (!r.ok) return setSt({ s: "fail", code: r.code });
    setSt({ s: "ok", svg: await deps.qr(r.text) });
    onShown();
  }, [deps, onShown]);
  useEffect(() => {
    void run();
  }, [run]);

  return (
    <div className="h-page h-id">
      <TopBar title={t("身份码")} back="page" onBack={back} />
      {st.s === "working" ? <p className="h-note">{t("正在登记…")}</p> : null}
      {st.s === "fail" ? (
        <div className="h-notice">
          <p className="h-notice-t">{failText(st.code)}</p>
          {st.code !== "unconfigured" ? <Button onClick={() => void run()}>{t("重试")}</Button> : null}
        </div>
      ) : null}
      {st.s === "ok" ? (
        <>
          <QrBox svg={st.svg} label={t("身份码")} />
          <Banner tone="ok">{t("已就绪，可出示给工作人员")}</Banner>
        </>
      ) : null}
      <section className="h-card">
        <h2>{t("数据存放")}</h2>
        <p className="h-help">{t("你的健康数据完全保存在这台设备上")}</p>
        <p className="h-help">{t("结果加密后在服务器暂存 7 天，只有你能解密。打开 PhysiMind 时自动收取")}</p>
      </section>
      <p className="h-note">
        {t("换手机时，在新手机上打开 PhysiMind → 更多 → 连接其他设备 → 出示连接码，再用旧手机扫，新手机就会用同一个身份码")}
      </p>
    </div>
  );
}
