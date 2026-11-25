/* 健康服务台：检测室服务人员的受理与录入（需求 2、协议 4）。列名单、取看板、各个动作都发给后端，每个请求以服务人员的身份
   签名；不是服务人员的只显示「无权限」。顾客备注、最近扫码只存在这台设备上，不联网。
   Every component here is given props and nothing else: whether this person is staff, the board, the notes, the codes
   read lately, the desk account and the code to show an admin as hooks (useGate, useBoard, useNotes, useRecent, useAccount, usePass), the standard
   kit (useMe, useApps, go, toast), the plugin's actions, and `t` for 健康服务台's words. Which screen is open, and the
   scan sheet and the dialogs over it, are the page's state. */
import { Button } from "@pol/ui-kit/button";
import { type ReactNode, useState } from "react";
import { BoardScreen, Code, CodesScreen, PendingScreen, RunningScreen } from "./board.tsx";
import { CheckInScreen, CustomerScreen } from "./customer.tsx";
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
  // Who this staff member is at the backend: their desk account (model desk.ts).
  const me = p.useAccount((a) => a ?? "");
  // The app's name as the city calls it, as on its tile; the page is called by it whatever it says, the refusal included.
  const title = p.useApps((apps) => apps.find((a) => a.name === "health-desk")?.title ?? "health-desk");
  // Which screen is open stays while the desk is closed for a moment (asked again whether this person is staff).
  const [screen, setScreen] = useState<Screen>({ k: "board" });

  const switcher = p.renderFactorySlot("city.switcher", {
    title,
    picture: { app: { icon: "p-asklepios", color: "teal" } },
    named: false,
  });

  let body: ReactNode;
  if (gate.k === "loading") body = <Plain title={title} switcher={switcher} text={t("正在读取…")} t={t} />;
  else if (gate.k === "noaccess") body = <NoAccess p={p} switcher={switcher} title={title} me={me} />;
  else if (gate.k === "error") body = <Plain title={title} switcher={switcher} text={failText(t, gate.code)} retry={p.recheck} t={t} />;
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
    case "checkin":
      return <CheckInScreen k={k} qr={screen.qr} uid={screen.uid} {...(screen.room ? { room: screen.room } : {})} />;
    case "submit":
      return <SubmitScreen k={k} qr={screen.qr} uid={screen.uid} />;
  }
}

/** 没有权限、没配置、出错、读取中：一页一句话。人人都能装这个应用，权限由后端把关。grant：签名许可被拒时的「去授权」，到工坊里服务台的页面 */
function Plain({
  title,
  switcher,
  text,
  retry,
  uid,
  t,
}: {
  readonly title: string;
  readonly switcher?: ReactNode;
  readonly text: string;
  readonly retry?: () => void;
  readonly uid?: string;
  readonly t: T;
}): ReactNode {
  return (
    <>
      <Bar title={title} switcher={switcher} t={t} />
      <div className="dk-center">
        <Note>{text}</Note>
        {uid ? (
          <fieldset className="dk-uid">
            <legend>{t("身份号")}</legend>
            <code>{uid}</code>
          </fieldset>
        ) : null}
        {retry ? (
          <Button variant="ghost" onClick={retry}>
            {t("重新检查")}
          </Button>
        ) : null}
      </div>
    </>
  );
}

/** Not staff (yet): the code to show an admin, made again every 30 seconds, and the account id to put in HEALTH_ADMINS. */
function NoAccess({
  p,
  switcher,
  title,
  me,
}: {
  readonly p: DeskProps;
  readonly switcher?: ReactNode;
  readonly title: string;
  readonly me: string;
}): ReactNode {
  const { t } = p;
  const pass = p.usePass((x) => x.figure);
  return (
    <>
      <Bar title={title} switcher={switcher} t={t} />
      <div className="dk-center">
        <Note>{t("你还不是工作人员。请把这个码给管理员扫，加入后点「重新检查」")}</Note>
        {pass ? (
          <figure className="dk-pass" aria-label={t("服务台码")}>
            <Code f={pass} />
          </figure>
        ) : (
          <Note>{t("正在生成…")}</Note>
        )}
        {me ? (
          <fieldset className="dk-uid">
            <legend>{t("服务台账户号")}</legend>
            <code>{me}</code>
          </fieldset>
        ) : null}
        <Button variant="ghost" onClick={p.recheck}>
          {t("重新检查")}
        </Button>
      </div>
    </>
  );
}
