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

  let body: ReactNode;
  if (gate.k === "loading") body = <Plain p={p} title={title} text={t("Loading…")} t={t} />;
  else if (gate.k === "noaccess") body = <NoAccess p={p} title={title} me={me} />;
  else if (gate.k === "error") body = <Plain p={p} title={title} text={failText(t, gate.code)} retry={p.recheck} t={t} />;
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
      return <RunningScreen k={k} qr={screen.qr} session={screen.session} />;
    case "checkin":
      return <CheckInScreen k={k} qr={screen.qr} uid={screen.uid} {...(screen.room ? { room: screen.room } : {})} />;
    case "submit":
      return <SubmitScreen k={k} qr={screen.qr} uid={screen.uid} />;
  }
}

function Plain({
  p,
  title,
  text,
  retry,
  uid,
  t,
}: {
  readonly p: DeskProps;
  readonly title: string;
  readonly text: string;
  readonly retry?: () => void;
  readonly uid?: string;
  readonly t: T;
}): ReactNode {
  return (
    <>
      <Bar title={title} p={p} t={t} />
      <div className="dk-center">
        <Note>{text}</Note>
        {uid ? (
          <fieldset className="dk-uid">
            <legend>{t("Identity ID")}</legend>
            <code>{uid}</code>
          </fieldset>
        ) : null}
        {retry ? (
          <Button variant="ghost" onClick={retry}>
            {t("Check Again")}
          </Button>
        ) : null}
      </div>
    </>
  );
}

function NoAccess({ p, title, me }: { readonly p: DeskProps; readonly title: string; readonly me: string }): ReactNode {
  const { t } = p;
  const pass = p.usePass((x) => x.figure);
  return (
    <>
      <Bar title={title} p={p} t={t} />
      <div className="dk-center">
        <Note>{t("You’re not staff yet. Have an admin scan this code, then choose Check Again.")}</Note>
        {pass ? (
          <figure className="dk-pass" aria-label={t("Desk code")}>
            <Code f={pass} />
          </figure>
        ) : (
          <Note>{t("Generating…")}</Note>
        )}
        {me ? (
          <fieldset className="dk-uid">
            <legend>{t("Desk account ID")}</legend>
            <code>{me}</code>
          </fieldset>
        ) : null}
        <Button variant="ghost" onClick={p.recheck}>
          {t("Check Again")}
        </Button>
      </div>
    </>
  );
}
