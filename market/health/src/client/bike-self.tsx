import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { useCallback, useEffect, useRef, useState } from "react";
import { type BikeCheck, type BikeSample, type BikeSession, type BikeState, HR_WARN_MS, readinessOf } from "./bike-flow.ts";
import { bikePage } from "./bike-model.ts";
import type { Deps } from "./deps.ts";
import { DevicePhoto } from "./device-photo.tsx";
import { TopBar } from "./parts.tsx";
import { type SpeedUnit, speedIn, speedLabel, speedUnitOf } from "./speed.ts";

const t = domain("health");

const hintText = (h: string): string => {
  switch (h) {
    case "no_hr":
      return t("请戴好心率带（电极沾湿、方向正确）");
    case "no_bike":
      return t("请踩几下唤醒车");
    case "down":
      return t("设备暂时离线，请找工作人员");
    case "not_ready":
      return t("车或心率带还没准备好，请稍后再试");
    default:
      return t("正在连接设备…");
  }
};

const reasonText = (r: string | null): string => {
  switch (r) {
    case "idle":
      return t("60 秒没有踩踏，测试已自动结束");
    case "offline":
      return t("设备断开了连接，测试已自动结束");
    case "max":
      return t("已满 2 小时，测试已自动结束");
    case "no_hr":
      return t("60 秒没有心率，测试已自动结束");
    default:
      return t("测试已结束");
  }
};

const failText = (code: string): string => {
  switch (code) {
    case "network":
      return t("连不上服务器，请检查网络");
    case "slow":
      return t("操作过于频繁，请稍后重试");
    case "clock":
      return t("设备时间有偏差，请校正后重试");
    case "gone":
      return t("找不到这台设备");
    case "denied":
      return t("请先登录你的身份");
    default:
      return t("出了点问题，请重试");
  }
};

export const clockOf = (ms: number): string => {
  const s = Math.floor(ms / 1000);
  const mm = String(Math.floor(s / 60) % 60).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return s >= 3600 ? `${Math.floor(s / 3600)}:${mm}:${ss}` : `${mm}:${ss}`;
};

const unit = (): SpeedUnit => speedUnitOf(typeof navigator === "undefined" ? [] : navigator.languages);

function LiveFigures({ sample }: { sample: BikeSample | null }) {
  const s = sample;
  const u = unit();
  const shown = (v: number | null | undefined, digits = 0): string =>
    v === null || v === undefined ? "–" : fmt.number(v, { maximumFractionDigits: digits });
  return (
    <dl className="h-bike-live">
      <div>
        <dt>{t("功率")}</dt>
        <dd>
          <b>{shown(s?.power)}</b> W
        </dd>
      </div>
      <div>
        <dt>{t("踏频")}</dt>
        <dd>
          <b>{shown(s?.cadence)}</b> {t("转/分")}
        </dd>
      </div>
      <div>
        <dt>{t("心率")}</dt>
        <dd>
          <b>{shown(s?.hr)}</b> {t("次/分")}
        </dd>
      </div>
      <div>
        <dt>{t("速度")}</dt>
        <dd>
          <b>{shown(s?.speed === null || s?.speed === undefined ? null : speedIn(s.speed, u), 1)}</b> {speedLabel(u)}
        </dd>
      </div>
    </dl>
  );
}

export function BikeSelf({
  deps,
  device,
  name,
  back,
  changed,
}: {
  deps: Deps;
  device: string;
  name: string;
  back: () => void;
  changed: () => void;
}) {
  const [state, setState] = useState<BikeState | null>(null);
  const [sample, setSample] = useState<BikeSample | null>(null);
  const [connected, setConnected] = useState(false);
  const [mine, setMine] = useState<BikeSession | null>(null);
  const [lastHr, setLastHr] = useState<number | null>(null);
  const [refused, setRefused] = useState(false);
  const [unsaved, setUnsaved] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [watch, setWatch] = useState(0);
  const [now, setNow] = useState(() => deps.now());
  const [pending, setPending] = useState(false);
  const alive = useRef(true);

  useEffect(
    () =>
      deps.bikeLive(device, {
        state: (s) => {
          setState(s);
          setConnected(true);
        },
        sample: (s) => {
          setSample(s);
          if (s.hr !== null) setLastHr(deps.now());
        },
        connected: setConnected,
      }),
    [deps, device],
  );

  const onResult = useCallback(
    (r: BikeCheck) => {
      if (!alive.current || !r.ok) return;
      setMine(r.session);
      setUnsaved(r.unsaved);
      if (r.taken > 0) changed();
    },
    [changed],
  );

  useEffect(() => {
    alive.current = true;
    void (async () => {
      if (!(await deps.bike.saved(device))) return;
      const r = await deps.bike.check(device);
      onResult(r);
      if (r.ok && (r.unsaved || deps.bike.following(r.session))) setWatch((n) => n + 1);
    })();
    return () => {
      alive.current = false;
    };
  }, [deps, device, onResult]);

  useEffect(() => {
    if (watch === 0) return;
    return deps.bike.follow(device, { visible: deps.visible, onVisible: deps.onVisible, onResult });
  }, [watch, deps, device, onResult]);

  const riding = mine?.state === "open";
  useEffect(() => {
    if (!riding) return;
    const id = setInterval(() => setNow(deps.now()), 1000);
    return () => clearInterval(id);
  }, [riding, deps]);

  const page = bikePage(
    { readiness: connected ? readinessOf(state, sample) : "waiting", mine, lastHr, refused, unsaved, now: riding ? now : deps.now() },
    HR_WARN_MS,
  );
  const testing = pending || page.phase === "riding" || page.phase === "sorting" || page.phase === "unsaved";
  useEffect(() => (testing ? deps.db.pin() : undefined), [testing, deps]);

  const act = async (f: () => Promise<void>) => {
    if (pending) return;
    setPending(true);
    setErr(null);
    try {
      await f();
    } finally {
      if (alive.current) setPending(false);
    }
  };
  const begin = () =>
    act(async () => {
      setRefused(false);
      const r = await deps.bike.start(device);
      if (!alive.current) return;
      if (!r.ok) {
        if (r.code === "not_ready") return setRefused(true);
        return setErr(r.code);
      }
      const at = deps.now();
      setNow(at);
      setLastHr(null);
      setMine({ id: r.session, state: "open", from: at, to: null, reason: null, result: null });
      setWatch((n) => n + 1);
    });
  const end = () =>
    act(async () => {
      const r = await deps.bike.stop(device);
      if (!alive.current) return;
      if (!r.ok) return setErr(r.code);
      setWatch((n) => n + 1);
    });

  return (
    <div className="h-page h-self h-bike">
      <TopBar title={t("功率自行车")} back="page" onBack={back} />
      <p className="h-dev">{name}</p>
      <DevicePhoto kind="bike" />
      <LiveFigures sample={connected ? sample : null} />
      {page.phase === "riding" ? (
        <section className="h-card h-bike-ride" aria-live="polite">
          <p className="h-bike-clock" role="timer">
            {clockOf(page.elapsed)}
          </p>
          {page.hrWarn ? (
            <p className="h-notice-t" role="alert">
              {t("没有收到心率，请检查心率带（电极沾湿、方向正确）")}
            </p>
          ) : (
            <p className="h-note">{t("骑完点「结束测试」")}</p>
          )}
          <Button variant="primary" disabled={pending} onClick={() => void end()}>
            {pending ? t("正在结束…") : t("结束测试")}
          </Button>
        </section>
      ) : (
        <>
          {page.phase === "sorting" ? (
            <div className="h-notice h-wait" role="status">
              <span className="h-spin" aria-hidden="true" />
              <p className="h-notice-t">{t("正在整理数据…")}</p>
              <p className="h-note">{reasonText(page.reason)}</p>
            </div>
          ) : null}
          {page.phase === "unsaved" ? (
            <div className="h-notice h-wait" role="status">
              <span className="h-spin" aria-hidden="true" />
              <p className="h-notice-t">{t("数据已收到，还没存入本机，正在重试…")}</p>
              <p className="h-note">{t("不要关掉这个页面")}</p>
            </div>
          ) : null}
          {page.phase === "saved" ? (
            <div className="h-notice" role="status">
              <p className="h-notice-t">{t("这次骑行 {time} 已存入本机", { time: clockOf(page.elapsed) })}</p>
              {page.reason && page.reason !== "user" ? <p className="h-note">{reasonText(page.reason)}</p> : null}
              <Button variant="secondary" onClick={() => deps.shell.go("health/bike")}>
                {t("查看骑行记录")}
              </Button>
            </div>
          ) : null}
          {page.phase === "empty" ? (
            <div className="h-notice" role="status">
              <p className="h-notice-t">{t("这次没有记录到骑行数据")}</p>
              <p className="h-note">{reasonText(page.reason)}</p>
            </div>
          ) : null}
          {page.hint ? <p className="h-notice-t">{hintText(page.hint)}</p> : null}
          {err ? <p className="h-notice-t">{failText(err)}</p> : null}
          {!page.hint && !err && page.phase === "idle" ? <p className="h-note">{t("车和心率带都准备好了，可以开始")}</p> : null}
          <Button variant="primary" disabled={pending || !page.canStart || page.phase === "sorting"} onClick={() => void begin()}>
            {pending ? t("正在开始…") : t("开始测试")}
          </Button>
        </>
      )}
    </div>
  );
}
