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
  const me = p.useAccount((a) => a ?? "");
  const title = p.useApps((apps) => apps.find((a) => a.name === "health-desk")?.title ?? "health-desk");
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
