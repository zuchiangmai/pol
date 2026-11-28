/* 连接其他设备（link-flow.ts，后端协议 3.5；负责人 2026-11-24 定：一个入口，进去再选）。
   码是单向的：出示码的一台收身份，扫码的一台交出身份，所以两个选项写明哪台做哪样。
   出示连接码（新设备上）：显示二维码和可复制的连接码 → 等另一台交来 → 核对两边的核对码一致 → 存下，身份码从此和另一台的一样。
   扫描连接码（已在使用的设备上）：扫或粘贴新设备的码 → 确认那是自己的设备 → 交出去 → 显示核对码，请用户到新设备上核对。
   这台还没有健康账户时没有身份可交，不让扫，请它出示。 */

import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { useEffect, useRef, useState } from "react";
import type { Deps } from "./deps.ts";
import type { Fail, Join, Received } from "./link-flow.ts";
import { Banner, QrBox, TopBar } from "./parts.tsx";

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

/** 连接其他设备：选这台是出示码还是扫码 */
export function LinkHub({ deps, back }: { deps: Deps; back: () => void }) {
  /* null: still reading; false: no account here, so nothing to hand over */
  const [has, setHas] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    void deps.account
      .get(false)
      .then((a) => live && setHas(!!a))
      .catch(() => live && setHas(false));
    return () => {
      live = false;
    };
  }, [deps]);
  return (
    <div className="h-page h-id">
      <TopBar title={t("连接其他设备")} back="page" onBack={back} />
      <p className="h-help">{t("不同设备之间可以在局域网内同步数据")}</p>
      <section className="h-card">
        <h2>{t("这台是新设备")}</h2>
        <p className="h-help">{t("从其他设备中拉取数据")}</p>
        <Button variant="primary" onClick={() => deps.shell.go("health/link/join")}>
          {t("出示连接码")}
        </Button>
      </section>
      <section className="h-card">
        <h2>{t("这台已在使用")}</h2>
        <p className="h-help">{t("向其他设备发送数据")}</p>
        {has === false ? (
          <p className="h-warn">{t("这台设备还没有可以发送的 PhysiMind 身份。请选「出示连接码」，用之前的设备来扫")}</p>
        ) : null}
        <Button disabled={!has} onClick={() => deps.shell.go("health/link/give")}>
          {t("扫描连接码")}
        </Button>
      </section>
    </div>
  );
}

type JoinState =
  | { s: "starting" }
  | { s: "showing"; svg: string; text: string }
  | { s: "check"; got: Received; replaces: boolean }
  | { s: "done" }
  | { s: "fail"; code: Fail["code"] };

/** 新设备：出示连接码 */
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
      setSt({ s: "showing", svg: await deps.qr(j.text), text: j.text });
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
    if (replaces) {
      await deps.inbox.pollOnce().catch(() => undefined);
      /* pol: and ForceDecks results still waiting for the old account */
      await deps.fd.catchUp().catch(() => 0);
    }
    await deps.link.adopt(got);
    await deps.forgetAccount();
    setSt({ s: "done" });
  };

  const copy = async (text: string) =>
    deps.shell.toast((await deps.copy(text).catch(() => false)) ? t("已复制") : t("复制失败，请手动复制"));

  return (
    <div className="h-page h-id">
      <TopBar title={t("出示连接码")} back="page" onBack={back} />
      {st.s === "starting" ? <p className="h-note">{t("正在准备…")}</p> : null}
      {st.s === "showing" ? (
        <>
          <QrBox svg={st.svg} label={t("连接码")} />
          <Banner>
            {t("在之前的设备上打开 PhysiMind → 更多 → 连接其他设备 → 扫描连接码，扫这个码。扫不了时，复制下面的连接码，到那台设备上粘贴")}
          </Banner>
          <div className="h-copy">
            <code>{st.text}</code>
            <Button variant="ghost" onClick={() => void copy(st.text)}>
              {t("复制")}
            </Button>
          </div>
          <p className="h-note">{t("正在等待另一台设备…")}</p>
        </>
      ) : null}
      {st.s === "check" ? (
        <section className="h-card">
          <h2>{t("核对码")}</h2>
          <p className="h-check">{st.got.check}</p>
          <p className="h-help">{t("请确认和另一台设备上显示的一致。不一致就取消，可能有人抢先扫了你的码")}</p>
          {st.replaces ? <p className="h-help">{t("这台设备的身份码会换成另一台的，还没收到的结果会收不到")}</p> : null}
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
          <Banner tone="ok">{t("已连接，两台设备现在用同一个身份码")}</Banner>
          <Button onClick={back}>{t("完成")}</Button>
        </>
      ) : null}
      {st.s === "fail" ? (
        <div className="h-notice">
          <p className="h-notice-t">{failText(st.code)}</p>
          <Button onClick={() => setRound((n) => n + 1)}>{t("重新开始")}</Button>
        </div>
      ) : null}
      <p className="h-note">
        {t("用你之前的设备扫码连接这台新设备。连接完成后，数据可以在同一个网络里用「局域网同步」互传，或用「备份与换设备」同步。")}
      </p>
    </div>
  );
}

type GiveState =
  | { s: "idle" }
  | { s: "confirm"; link: { channel: string; pk: Uint8Array } }
  | { s: "sending" }
  | { s: "sent"; check: string }
  | { s: "fail"; code: Fail["code"] };

/** 已在使用的设备：扫描连接码 */
export function LinkGive({ deps, back }: { deps: Deps; back: () => void }) {
  const [st, setSt] = useState<GiveState>({ s: "idle" });
  const scan = () =>
    deps.scan(t("扫描新设备的连接码"), t("在新设备上打开 PhysiMind → 更多 → 连接其他设备 → 出示连接码；也可以粘贴连接码"), (code) => {
      const link = deps.link.read(code);
      if (!link) return t("这不是 PhysiMind 的连接码");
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
      <TopBar title={t("扫描连接码")} back="page" onBack={back} />
      {st.s === "idle" ? (
        <section className="h-card">
          <p className="h-help">
            {t("连接一台新设备。连接完成后，数据可以在同一个网络里用「局域网同步」互传，或用「备份与换设备」同步。")}
          </p>
          <Button variant="primary" onClick={scan}>
            {t("扫描新设备的连接码")}
          </Button>
        </section>
      ) : null}
      {st.s === "confirm" ? (
        <section className="h-card">
          <p className="h-help">{t("显示这个码的设备会用上你的 PhysiMind 身份。只在那是你自己的设备时继续")}</p>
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
          <p className="h-help">{t("在新设备上核对这组数字，一致就在新设备上确认")}</p>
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
