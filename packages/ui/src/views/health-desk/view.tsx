/* 健康服务台：检测室服务人员的受理与录入（需求 2、协议 4）。V0.2 的 view.tsx：列名单、取看板、各个动作都发给后端，
   每个请求由应用以服务人员的身份签名（api.detach）。不是服务人员的只显示「无权限」。顾客备注只存在这台设备上，不联网。 */

import type { Envelope } from "@pol/app-kit/views/envelope";
import type { HealthDeskApi } from "@pol/app-kit/views/health-desk";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { home } from "../../v02/lib/frame.js";
import { domain } from "../../v02/lib/i18n.js";
import { Raw } from "../../v02/lib/live.jsx";
import { Button } from "../../v02/ui/button.tsx";
import { BoardScreen, CodesScreen, PendingScreen, RunningScreen } from "./board.tsx";
import type { Ctx, Deps, DeskOs, Screen } from "./ctx.ts";
import { CheckInScreen, CustomerScreen, ReissueScreen } from "./customer.tsx";
import { backendNet } from "./lib/health/desk/backend.ts";
import { createDesk } from "./lib/health/desk/desk.ts";
import { createNotes } from "./lib/health/desk/notes.ts";
import { createRecent } from "./lib/health/desk/recent.ts";
import { Note } from "./parts.tsx";
import { StaffScreen } from "./staff.tsx";
import { SubmitScreen } from "./submit-form.tsx";
import { failText } from "./text.ts";
import { useBoard, useGate } from "./use-desk.ts";

const t = domain("health-desk");
const POLL_MS = 5000;

export function DeskView({ os, api, deps }: { os: DeskOs; api: HealthDeskApi; deps?: Deps }) {
  const sign = useCallback((type: string, body: Record<string, unknown>) => api.detach(type, body), [api]);
  const desk = useMemo(() => createDesk(sign, deps?.net ?? backendNet()), [sign, deps?.net]);
  const notes = useMemo(() => createNotes(api), [api]);
  const recent = useMemo(() => createRecent(api), [api]);
  const me = os.me().id;
  const [attempt, setAttempt] = useState(0);
  const [revoked, setRevoked] = useState(false);
  const gate = useGate(desk, me, attempt);
  const ready = gate.k === "ready" && !revoked;
  const { board, at: boardAt, err, refresh } = useBoard(desk, ready, deps?.pollMs ?? POLL_MS, () => setRevoked(true));
  /* 网络出错时签好的请求：同一个动作下次原样重发（V0.2） */
  const retries = useRef(new Map<string, Envelope>());
  const [screen, setScreen] = useState<Screen>({ k: "board" });
  const [map, setMap] = useState<Record<string, string>>({});
  const asked = useRef(new Set<string>());
  const now = deps?.now ?? Date.now;

  const want = useCallback(
    (uids: string[]) => {
      for (const uid of uids) {
        if (asked.current.has(uid)) continue;
        asked.current.add(uid);
        void notes.get(uid).then((v) => setMap((m) => (uid in m ? m : { ...m, [uid]: v ?? "" })));
      }
    },
    [notes],
  );

  const c = useMemo<Ctx | null>(() => {
    if (!desk) return null;
    const toBoard = () => {
      setScreen({ k: "board" });
      void refresh();
    };
    return {
      os,
      desk,
      notes,
      recent,
      board,
      boardAt,
      admin: gate.k === "ready" && gate.admin,
      now,
      maxCt: deps?.maxCt,
      sign,
      label: (uid) => map[uid]?.trim() || t("顾客 ·· {tail}", { tail: uid.slice(-4) }),
      noteOf: (uid) => map[uid] ?? "",
      setNote(uid, text) {
        setMap((m) => ({ ...m, [uid]: text }));
        asked.current.add(uid);
        void notes.set(uid, text);
      },
      want,
      go: setScreen,
      home: toBoard,
      async customer(qr) {
        const w = await desk.who(qr);
        if (w.ok) setScreen({ k: "customer", qr, who: w.body });
        else {
          /* 取不到就回看板，但要说一声：以前什么提示都没有，像是点了没反应 */
          os.toast(failText(w.code), true);
          if (w.code === "auth") setRevoked(true);
          toBoard();
        }
      },
      fail(code, context) {
        os.toast(failText(code, context), true);
        if (code === "auth") setRevoked(true);
      },
      refresh: () => void refresh(),
      async act(key, run) {
        const signed = retries.current.get(key);
        let r = await run(signed ? { signed } : {});
        /* 时间差太大的旧签名不能再用：丢掉重签 */
        if (!r.ok && r.code === "clock" && signed) {
          retries.current.delete(key);
          r = await run({});
        }
        if (!r.ok && r.code === "network" && r.signed) retries.current.set(key, r.signed);
        else retries.current.delete(key);
        return r;
      },
    };
  }, [os, desk, sign, notes, recent, board, boardAt, gate, map, want, refresh, deps?.maxCt, now]);

  // 看板每次更新，把正在用的顾客的备注读出来
  const uids = board ? [...board.devices, ...board.rooms].flatMap((l) => (l.open ? [l.open.uid] : [])) : [];
  const uidKey = uids.join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: as in V0.2, runs again only when the people on the board change
  useEffect(() => want(uids), [uidKey, want]);

  const retry = () => {
    setRevoked(false);
    setAttempt((n) => n + 1);
  };

  // pol: the page is called by the app's name (健康服务台) whatever it says, the refusal included (V0.2 headed that
  // one 无权限, which its line says again); the backend is always the one in lib/health/desk/backend.ts.
  let body: React.ReactNode;
  if (gate.k === "loading") body = <Plain title={os.title()} text={t("正在读取…")} />;
  else if (gate.k === "noaccess" || revoked)
    body = <Plain title={os.title()} text={t("此账号不是服务人员，无法使用服务台。请联系管理员授权")} retry={retry} uid={me} />;
  else if (gate.k === "error")
    body = (
      <Plain title={os.title()} text={failText(gate.code)} retry={retry} {...(gate.code === "denied" ? { grant: () => os.go("workshop/health-desk") } : {})} />
    );
  else if (c) body = <Screens c={c} screen={screen} err={err} />;

  return (
    <div className="frame dk">
      <div className="dk-page">{body}</div>
    </div>
  );
}

function Screens({ c, screen, err }: { c: Ctx; screen: Screen; err: string | null }) {
  switch (screen.k) {
    case "board":
      return <BoardScreen c={c} err={err} />;
    case "pending":
      return <PendingScreen c={c} />;
    case "codes":
      return <CodesScreen c={c} />;
    case "staff":
      return c.admin ? <StaffScreen c={c} /> : <BoardScreen c={c} err={err} />;
    case "customer":
      return <CustomerScreen c={c} qr={screen.qr} who={screen.who} />;
    case "running":
      return <RunningScreen c={c} session={screen.session} />;
    case "reissue":
      return <ReissueScreen c={c} qr={screen.qr} uid={screen.uid} />;
    case "checkin":
      return <CheckInScreen c={c} qr={screen.qr} uid={screen.uid} {...(screen.room ? { room: screen.room } : {})} />;
    case "submit":
      return <SubmitScreen c={c} qr={screen.qr} uid={screen.uid} />;
  }
}

/** 没有权限、没配置、出错、读取中：一页一句话。人人都能装这个应用，权限由后端把关。 */
/** grant：签名许可被拒时的「去授权」，到工坊里服务台的页面 */
function Plain({ title, text, retry, uid, grant }: { title: string; text: string; retry?: () => void; uid?: string; grant?: () => void }) {
  return (
    <>
      <header className="dk-bar">
        <Raw html={home()} />
        <h1>{title}</h1>
      </header>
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
