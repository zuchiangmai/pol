/* 健康服务台：检测室服务人员的受理与录入（需求 2、协议 4）。列名单、取看板、各个动作都发给后端，每个请求以服务人员的身份
   签名；不是服务人员的只显示「无权限」。顾客备注、最近扫码只存在这台设备上，不联网。
   Every component here is given props and nothing else: whether this person is staff, the board, the notes, the codes
   read lately and what people are called as hooks (useGate, useBoard, useNotes, useRecent, useNames), the standard
   kit (useMe, useApps, go, toast), the plugin's actions, and `t` for 健康服务台's words. Which screen is open, and the
   scan sheet and the dialogs over it, are the page's state. */
import { Button } from "@pol/ui-kit/button";
import { type ReactNode, useState } from "react";
import { BoardScreen, CodesScreen, PendingScreen, RunningScreen } from "./board.tsx";
import { CheckInScreen, CustomerScreen, ReissueScreen } from "./customer.tsx";
import type { DeskProps, Kit, Screen, T } from "./face.ts";
import { Bar, Note } from "./parts.tsx";
import { StaffScreen } from "./staff.tsx";
import { SubmitScreen } from "./submit-form.tsx";
import { failText } from "./text.ts";
import "@pol/ui-kit/kiln.css";
import "./health-desk.css";

export function DeskPage(p: DeskProps): ReactNode {
  const { t } = p;
  const gate = p.useGate((g) => g);
  const me = p.useMe((m) => m.did ?? "");
  // The app's name as the city calls it, as on its tile; the page is called by it whatever it says, the refusal included.
  const title = p.useApps((apps) => apps.find((a) => a.name === "health-desk")?.title ?? "health-desk");
  // Which screen is open stays while the desk is closed for a moment (asked again whether this person is staff).
  const [screen, setScreen] = useState<Screen>({ k: "board" });

  let body: ReactNode;
  if (gate.k === "loading") body = <Plain title={title} text={t("正在读取…")} t={t} />;
  else if (gate.k === "noaccess")
    body = <Plain title={title} text={t("此账号不是服务人员，无法使用服务台。请联系管理员授权")} retry={p.recheck} uid={me} t={t} />;
  else if (gate.k === "error")
    body = (
      <Plain
        title={title}
        text={failText(t, gate.code)}
        retry={p.recheck}
        {...(gate.code === "denied" ? { grant: () => p.go("/workshop/health-desk") } : {})}
        t={t}
      />
    );
  else body = <Screens p={p} title={title} admin={gate.admins.includes(me)} screen={screen} setScreen={setScreen} />;

  return (
    <div className="frame dk">
      <div className="dk-page">{body}</div>
    </div>
  );
}

function Screens({
  p,
  title,
  admin,
  screen,
  setScreen,
}: {
  readonly p: DeskProps;
  readonly title: string;
  readonly admin: boolean;
  readonly screen: Screen;
  readonly setScreen: (s: Screen) => void;
}): ReactNode {
  const { t } = p;
  const home = (): void => {
    setScreen({ k: "board" });
    p.refresh();
  };
  const fail = (code: string, context?: string): void => {
    p.toast(failText(t, code, context), true);
    if (code === "auth") p.revoke();
  };
  const k: Kit = {
    p,
    t,
    title,
    admin,
    go: setScreen,
    home,
    fail,
    async customer(qr) {
      const w = await p.who(qr);
      if (w.ok) setScreen({ k: "customer", qr, who: w.body });
      else {
        /* 取不到就回看板，但要说一声：以前什么提示都没有，像是点了没反应 */
        p.toast(failText(t, w.code), true);
        if (w.code === "auth") p.revoke();
        home();
      }
    },
  };
  switch (screen.k) {
    case "board":
      return <BoardScreen k={k} />;
    case "pending":
      return <PendingScreen k={k} />;
    case "codes":
      return <CodesScreen k={k} />;
    case "staff":
      return admin ? <StaffScreen k={k} /> : <BoardScreen k={k} />;
    case "customer":
      return <CustomerScreen k={k} qr={screen.qr} who={screen.who} />;
    case "running":
      return <RunningScreen k={k} session={screen.session} />;
    case "reissue":
      return <ReissueScreen k={k} qr={screen.qr} uid={screen.uid} />;
    case "checkin":
      return <CheckInScreen k={k} qr={screen.qr} uid={screen.uid} {...(screen.room ? { room: screen.room } : {})} />;
    case "submit":
      return <SubmitScreen k={k} qr={screen.qr} uid={screen.uid} />;
  }
}

/** 没有权限、没配置、出错、读取中：一页一句话。人人都能装这个应用，权限由后端把关。grant：签名许可被拒时的「去授权」，到工坊里服务台的页面 */
function Plain({
  title,
  text,
  retry,
  uid,
  grant,
  t,
}: {
  readonly title: string;
  readonly text: string;
  readonly retry?: () => void;
  readonly uid?: string;
  readonly grant?: () => void;
  readonly t: T;
}): ReactNode {
  return (
    <>
      <Bar title={title} t={t} />
      <div className="dk-center">
        <Note>{text}</Note>
        {uid ? (
          <fieldset className="dk-uid">
            <legend>{t("身份号")}</legend>
            <code>{uid}</code>
          </fieldset>
        ) : null}
        {grant ? <Button onClick={grant}>{t("去授权")}</Button> : null}
        {retry ? (
          <Button variant="ghost" onClick={retry}>
            {t("重新检查")}
          </Button>
        ) : null}
      </div>
    </>
  );
}
