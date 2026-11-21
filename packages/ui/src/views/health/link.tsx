/* 连接设备的两页（link-flow.ts，后端协议 3.5）。
   连接已有设备（新设备上）：显示二维码 → 等旧设备交来 → 核对两边的核对码一致 → 存下，身份码从此和旧设备的一样。
   连接新设备（旧设备上）：扫新设备的码 → 确认那是自己的设备 → 交出去 → 显示核对码，请用户到新设备上核对。 */
import { useEffect, useRef, useState } from "react";
import { domain } from "../../v02/lib/i18n.js";
import { Button } from "../../v02/ui/button";
import type { Deps } from "./deps.ts";
import type { Fail, Join, Received } from "./link-flow.ts";
import { Banner, TopBar } from "./parts.tsx";

const t = domain("health");

const failText = (code: Fail["code"]): string => {
  switch (code) {
    case "network":
      return t("无法连接服务台");
    case "expired":
      return t("等待超时，请重新开始");
    case "busy":
      return t("连接失败，请重新开始");
    case "invalid":
      return t("收到的内容无效，请重新开始");
    case "slow":
      return t("操作过于频繁，请稍后重试");
    default:
      return t("连接失败，请重新开始");
  }
};

type JoinState =
  | { s: "starting" }
  | { s: "showing"; svg: string }
  | { s: "check"; got: Received; replaces: boolean }
  | { s: "done" }
  | { s: "fail"; code: Fail["code"] };

/** 新设备：连接已有设备 */
export function LinkJoin({ deps, back }: { deps: Deps; back: () => void }) {
  const [st, setSt] = useState<JoinState>({ s: "starting" });
  const [round, setRound] = useState(0);
  const join = useRef<Join | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` is what 重新开始 changes, to start a new link
  useEffect(() => {
    let stopped = false;
    void (async () => {
      const j = await deps.link.join();
      join.current = j;
      if (stopped) return;
      setSt({ s: "showing", svg: await deps.qr(j.text) });
      const r = await deps.link.wait(j, () => stopped);
      if (stopped) return;
      if (!r.ok) return setSt({ s: "fail", code: r.code });
      const mine = await deps.account.get(false);
      setSt({ s: "check", got: r.got, replaces: !!mine && mine.id !== r.got.account });
    })();
    return () => {
      stopped = true;
    };
  }, [deps, round]);

  const confirm = async (got: Received, replaces: boolean) => {
    /* 换掉这台原有的账户之前，先用它收一次件：之后发给旧账户的结果这台就收不到了 */
    if (replaces) await deps.inbox.pollOnce().catch(() => undefined);
    await deps.link.adopt(got);
    await deps.forgetAccount();
    setSt({ s: "done" });
  };

  return (
    <div className="h-page h-id">
      <TopBar title={t("连接已有设备")} back="page" onBack={back} />
      {st.s === "starting" ? <p className="h-note">{t("正在准备…")}</p> : null}
      {st.s === "showing" ? (
        <>
          {/* biome-ignore lint/security/noDangerouslySetInnerHtml: the QR code's SVG, drawn on this device from a one-time code */}
          <div className="h-qr" role="img" aria-label={t("连接码")} dangerouslySetInnerHTML={{ __html: st.svg }} />
          <Banner>{t("在旧手机上打开健康 → 更多 → 连接新设备，扫这个码")}</Banner>
          <p className="h-note">{t("正在等待旧手机…")}</p>
        </>
      ) : null}
      {st.s === "check" ? (
        <section className="h-card">
          <h2>{t("核对码")}</h2>
          <p className="h-check">{st.got.check}</p>
          <p className="h-help">{t("请确认和旧手机上显示的一致。不一致就取消，可能有人抢先扫了你的码")}</p>
          {st.replaces ? <p className="h-help">{t("这台设备的身份码会换成旧手机的，还没收到的结果会收不到")}</p> : null}
          <Button variant="primary" onClick={() => void confirm(st.got, st.replaces)}>
            {t("一致，连接")}
          </Button>
          <Button variant="ghost" onClick={back}>
            {t("取消")}
          </Button>
        </section>
      ) : null}
      {st.s === "done" ? (
        <>
          <Banner tone="ok">{t("已连接，这台设备和旧手机用同一个身份码")}</Banner>
          <Button onClick={back}>{t("完成")}</Button>
        </>
      ) : null}
      {st.s === "fail" ? (
        <div className="h-notice">
          <p className="h-notice-t">{failText(st.code)}</p>
          <Button onClick={() => setRound((n) => n + 1)}>{t("重新开始")}</Button>
        </div>
      ) : null}
      <p className="h-note">{t("连接只交接身份码，不搬健康数据。要搬数据，请用「备份与换设备」")}</p>
    </div>
  );
}

type GiveState =
  | { s: "idle" }
  | { s: "confirm"; link: { channel: string; pk: Uint8Array } }
  | { s: "sending" }
  | { s: "sent"; check: string }
  | { s: "fail"; code: Fail["code"] };

/** 旧设备：连接新设备 */
export function LinkGive({ deps, back }: { deps: Deps; back: () => void }) {
  const [st, setSt] = useState<GiveState>({ s: "idle" });
  const scan = () =>
    deps.scan(t("扫描新设备的连接码"), t("在新设备的健康 → 更多 → 连接已有设备里"), (code) => {
      const link = deps.link.read(code);
      if (!link) return t("这不是健康的连接码");
      setSt({ s: "confirm", link });
      return true;
    });
  const give = async (link: { channel: string; pk: Uint8Array }) => {
    setSt({ s: "sending" });
    const r = await deps.link.give(link);
    setSt(r.ok ? { s: "sent", check: r.check } : { s: "fail", code: r.code });
  };

  return (
    <div className="h-page h-id">
      <TopBar title={t("连接新设备")} back="page" onBack={back} />
      {st.s === "idle" ? (
        <section className="h-card">
          <p className="h-help">{t("把你的健康身份交给另一台设备：两台用同一个身份码，检测结果两边都收得到")}</p>
          <Button variant="primary" onClick={scan}>
            {t("扫描新设备的连接码")}
          </Button>
        </section>
      ) : null}
      {st.s === "confirm" ? (
        <section className="h-card">
          <p className="h-help">{t("这会把你的健康身份交给显示这个码的设备。只在那是你自己的设备时继续")}</p>
          <Button variant="primary" onClick={() => void give(st.link)}>
            {t("继续")}
          </Button>
          <Button variant="ghost" onClick={() => setSt({ s: "idle" })}>
            {t("取消")}
          </Button>
        </section>
      ) : null}
      {st.s === "sending" ? <p className="h-note">{t("正在发送…")}</p> : null}
      {st.s === "sent" ? (
        <section className="h-card">
          <h2>{t("核对码")}</h2>
          <p className="h-check">{st.check}</p>
          <p className="h-help">{t("请在新设备上核对这组数字，一致后在新设备上确认")}</p>
          <Button onClick={back}>{t("完成")}</Button>
        </section>
      ) : null}
      {st.s === "fail" ? (
        <div className="h-notice">
          <p className="h-notice-t">{failText(st.code)}</p>
          <Button onClick={() => setSt({ s: "idle" })}>{t("重新开始")}</Button>
        </div>
      ) : null}
    </div>
  );
}
