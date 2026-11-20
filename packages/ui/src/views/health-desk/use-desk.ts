/* 服务台的几个钩子（V0.2 的 use-desk.ts）：打开页面时的权限检查、看板的轮询（只在页面可见时每 5 秒一次）。
   后端不存签名钥匙，所以不用先登记：列一次名单就知道是不是服务人员。不放界面文字。 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { Board, Desk } from "./lib/health/desk/desk.ts";

export type Gate = { k: "loading" } | { k: "noaccess" } | { k: "error"; code: string } | { k: "ready"; admin: boolean };

/** 页面打开时（和点「重新检查」时）列一次名单。名单对不是服务人员的回 auth，对服务人员返回管理员名单，本人在里面就是管理员。 */
export function useGate(desk: Desk, me: string, attempt: number): Gate {
  const [gate, setGate] = useState<Gate>({ k: "loading" });
  useEffect(() => {
    void attempt;
    let dead = false;
    setGate({ k: "loading" });
    (async () => {
      const s = await desk.staff();
      if (dead) return;
      if (s.ok) return setGate({ k: "ready", admin: s.body.admins.includes(me) });
      setGate(s.code === "auth" ? { k: "noaccess" } : { k: "error", code: s.code });
    })();
    return () => {
      dead = true;
    };
  }, [desk, me, attempt]);
  return gate;
}

/** 看板：开着页面时每 ms 毫秒取一次；页面不可见时不取，回到前台立刻取一次。收到 auth 说明权限被收回，交给 onAuth。 */
export function useBoard(desk: Desk, on: boolean, ms: number, onAuth: () => void) {
  const [board, setBoard] = useState<Board | null>(null);
  const [err, setErr] = useState<string | null>(null);
  /** 最近一次取成功的时刻 */
  const [at, setAt] = useState(0);
  const flying = useRef(false);
  const again = useRef(false);
  const auth = useRef(onAuth);
  auth.current = onAuth;
  const load = useCallback(async () => {
    if (flying.current) {
      again.current = true;
      return;
    }
    flying.current = true;
    try {
      do {
        again.current = false;
        const r = await desk.board();
        if (r.ok) {
          setBoard(r.body);
          setAt(Date.now());
          setErr(null);
        } else if (r.code === "auth") auth.current();
        else setErr(r.code);
      } while (again.current);
    } finally {
      flying.current = false;
    }
  }, [desk]);
  useEffect(() => {
    if (!on) return;
    const tick = () => {
      if (document.visibilityState === "visible") void load();
    };
    tick();
    const timer = setInterval(tick, ms);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [on, ms, load]);
  return { board, at, err, refresh: load };
}
