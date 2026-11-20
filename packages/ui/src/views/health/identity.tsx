/* 身份码（全屏）。第一次点开才生成公钥并登记到服务台，登记成功才显示码（协议 1）；开机不登记。
   说明文字只讲两件事：数据在本机，检测结果加密后暂存在服务器上等用户下载（2026-11-15 用户决定，不再列经手情况）。 */
import { useCallback, useEffect, useState } from "react";
import { domain } from "../../v02/lib/i18n.js";
import { Button } from "../../v02/ui/button";
import type { Deps } from "./deps.ts";
import { Banner, TopBar } from "./parts.tsx";

const t = domain("health");

type State = { s: "working" } | { s: "ok"; svg: string } | { s: "fail"; code: string };

/** 失败码 → 一句话 */
export const failText = (code: string): string => {
  switch (code) {
    case "network":
      return t("无法连接服务台");
    case "denied":
      return t("健康更新后需要你重新允许签名，请在工坊的健康页面授权后重试");
    case "unconfigured":
      return t("服务台尚未配置");
    case "clock":
      return t("设备时间有偏差，请校正后重试");
    case "slow":
      return t("操作过于频繁，请稍后重试");
    default:
      return t("登记失败，请稍后重试");
  }
};

/** 签名许可被拒（denied）时的「去授权」：应用更新后要的新许可默认没给，到工坊里这个应用的页面去给 */
export function GrantButton({ deps, code }: { deps: Pick<Deps, "os">; code: string }) {
  if (code !== "denied") return null;
  return (
    <Button variant="primary" onClick={() => deps.os.go("workshop/health")}>
      {t("去授权")}
    </Button>
  );
}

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
          <GrantButton deps={deps} code={st.code} />
          {st.code !== "unconfigured" ? <Button onClick={() => void run()}>{t("重试")}</Button> : null}
        </div>
      ) : null}
      {st.s === "ok" ? (
        <>
          {/* biome-ignore lint/security/noDangerouslySetInnerHtml: the QR code's SVG, drawn on this device from the person's own code */}
          <div className="h-qr" role="img" aria-label={t("身份码")} dangerouslySetInnerHTML={{ __html: st.svg }} />
          <Banner tone="ok">{t("已就绪，可出示给服务人员")}</Banner>
        </>
      ) : null}
      <section className="h-card">
        <h2>{t("数据存放")}</h2>
        <p className="h-help">{t("你的健康数据完全保存在这台设备上")}</p>
        <p className="h-help">{t("结果加密后在服务器暂存 7 天，只有你能解密。打开健康应用时自动收取")}</p>
      </section>
      {/* pol: the code's UID comes from the person's identity (pol-keys.ts uidOf), so results reach a new phone once it is signed in as the same person: 连接新设备, from the avatar */}
      <p className="h-note">{t("换手机后身份码会变。如需补发旧手机上未领取的结果，请先在旧手机上点右上角的头像，再点「连接新设备」，让新手机登录你的身份")}</p>
    </div>
  );
}
