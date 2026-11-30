import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { HealthApp } from "./app.tsx";
import { BikeRoom, BikeRoomGate } from "./bike-room.tsx";
import { envOf, osOf } from "./env.ts";
import type { HealthProps, Live } from "./face.ts";
import { InAppGate } from "./gate.tsx";
import { appPageOf, latestApk, sentToApp, webPageOf } from "./get-app.ts";
import { GetApp } from "./get-app-page.tsx";
import "./health.css";
import { writeClip } from "./lib/clip.ts";
import { LiveCtx } from "./parts.tsx";
import { DEVICE, roomDeviceOf } from "./self-flow.ts";

const t = domain("health");

const standalone = (): boolean =>
  (typeof matchMedia === "function" && matchMedia("(display-mode: standalone)").matches) ||
  (navigator as { standalone?: boolean }).standalone === true;

export function HealthPage(p: HealthProps): ReactNode {
  const env = useMemo(() => envOf(navigator.userAgent, { standalone: standalone(), search: location.search }), []);
  const sub = p.sub ?? "";
  const toApp = sentToApp(sub, location.search);
  useEffect(() => {
    if (toApp) location.replace(appPageOf(location.pathname, toApp));
  }, [toApp]);
  if (toApp) return null;
  if (sub === "app") {
    const from = new URLSearchParams(location.search).get("from");
    return (
      <div className="ui-root v02">
        <GetApp
          os={osOf(navigator.userAgent)}
          web={from && DEVICE.test(from) ? webPageOf(location.pathname, from) : null}
          apk={() => latestApk(fetch)}
          open={(url) => location.assign(url)}
        />
      </div>
    );
  }
  if (env.kind === "inapp")
    return (
      <div className="ui-root v02">
        <InAppGate env={env} href={location.href} leave={(url) => location.assign(url)} copy={writeClip} />
      </div>
    );
  return <Wired p={p} />;
}

function Wired({ p }: { p: HealthProps }): ReactNode {
  const wiring = p.useWiring((w) => w);
  const [tried, setTried] = useState(false);
  useEffect(() => {
    if (!new URLSearchParams(location.search).has("via")) return;
    const u = new URL(location.href);
    u.searchParams.delete("via");
    history.replaceState(history.state, "", u.pathname + u.search + u.hash);
  }, []);
  const showSwitcher = !p.standalone && !standalone();
  const switcher = showSwitcher
    ? p.renderFactorySlot("city.switcher", {
        title: p.t("PhysiMind"),
        picture: { app: { icon: "p-health", color: "rose" } },
        named: false,
      })
    : undefined;
  const live: Live = useMemo(
    () => ({
      useDb: p.useDb,
      useInbox: p.useInbox,
      useScan: p.useScan,
      useTake: p.useTake,
      useApple: p.useApple,
      useLan: p.useLan,
      switcher,
    }),
    [p.useDb, p.useInbox, p.useScan, p.useTake, p.useApple, p.useLan, switcher],
  );
  let body: ReactNode;
  const room = roomDeviceOf(p.sub ?? "");
  const retry = () => {
    if (tried) location.reload();
    else {
      setTried(true);
      p.rewire();
    }
  };
  if (room)
    body =
      wiring.k === "ready" ? (
        <BikeRoom device={room} live={wiring.deps.bikeLive} />
      ) : (
        <BikeRoomGate failed={wiring.k === "failed"} retry={retry} />
      );
  else if (wiring.k === "ready")
    body = (
      <LiveCtx.Provider value={live}>
        <HealthApp sub={p.sub ?? ""} deps={wiring.deps} live={live} take={p.take} />
      </LiveCtx.Provider>
    );
  else
    body = (
      <div className="frame health">
        {wiring.k === "failed" ? (
          <div className="h-gate">
            <p className="h-note">{t("打开失败，请检查网络后重试")}</p>
            <Button onClick={retry}>{t("重试")}</Button>
          </div>
        ) : (
          <p className="h-note">{t("正在打开…")}</p>
        )}
      </div>
    );
  return <div className="ui-root v02">{body}</div>;
}
