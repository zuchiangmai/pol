/* 服务台的几个钩子：打开页面时的权限检查、看板。V0.2 向后端登记签名钥匙、列名单、每 5 秒取一次看板；
   pol 里这些都由应用从记录读好（api），这里只听它变了没有。场次到点自己结束，所以页面可见时仍每隔一会儿重画一次。
   不放界面文字。 */
import type { HealthDeskApi } from "@pol/app-kit/views/health-desk";
import { useEffect, useReducer } from "react";
import type { Board } from "./lib/health/desk/desk.ts";

export type Gate = { k: "loading" } | { k: "unconfigured" } | { k: "noaccess" } | { k: "error"; code: string } | { k: "ready"; admin: boolean };

/** 应用读到的东西变了就重画 */
function useWatch(api: HealthDeskApi): void {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => api.watch(bump), [api]);
}

/** 页面打开时（和点「重新检查」时）再读一次；是不是服务人员、是不是管理员，由应用按本城的职务和记录判 */
export function useGate(api: HealthDeskApi, attempt: number): Gate {
  useWatch(api);
  useEffect(() => {
    void attempt;
    api.load();
  }, [api, attempt]);
  return api.gate();
}

/** 看板：应用读到的；开着页面时每 ms 毫秒重画一次（到点结束的场次要消失），页面不可见时不画。 */
export function useBoard(api: HealthDeskApi, on: boolean, ms: number) {
  useWatch(api);
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!on) return;
    const tick = () => {
      if (document.visibilityState === "visible") bump();
    };
    const timer = setInterval(tick, ms);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [on, ms]);
  const board: Board | null = on ? api.board() : null;
  return { board, at: api.boardAt(), err: null as string | null, refresh: () => api.load() };
}
