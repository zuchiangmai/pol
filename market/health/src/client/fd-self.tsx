/* pol: ForceDecks 自助检测页（`/health/s/<设备>`，后端说这台是 forcedecks 时；逻辑在 fd-self-flow.ts）。
   第一次要出生年月和性别（个人档案里有就不再问），在设备上建档 →「开始检测」→ 设备屏幕上自己操作，这一页写着怎么做、
   屏幕上应该显示的名字 → 保存后结果自动出现在这里；建档、检测进行中每 3 秒问一次设备，离线就说一句请找工作人员；这次开始的检测结束、收到过结果，就打开测试记录（/health/fd）。设备有人在用、暂时不能用，都在这里说。 */

import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Deps } from "./deps.ts";
import { DevicePhoto } from "./device-photo.tsx";
import type { FdProfile, FdView, FetchResult } from "./fd-self-flow.ts";
import { TopBar } from "./parts.tsx";

const t = domain("health");

type State =
  | { s: "loading" }
  | { s: "form"; err?: string }
  | { s: "creating" }
  | { s: "profile_failed" }
  | { s: "ready"; err?: string }
  | { s: "busy" }
  | { s: "down" }
  | { s: "opening" }
  | { s: "open"; name: string | null }
  | { s: "closed" }
  | { s: "error"; code: string };

/** The page's state for what the backend says now; `got` counts results taken while on this page */
function stateOf(v: FdView): State {
  if (v.profile.state === "creating") return { s: "creating" };
  if (v.profile.state === "failed") return { s: "profile_failed" };
  const l = v.lease;
  if (!l) return { s: "ready" };
  if (l.state === "opening") return { s: "opening" };
  if (l.state === "open") return { s: "open", name: v.profile.name };
  return l.state === "failed" ? { s: "error", code: l.code ?? "failed" } : { s: "closed" };
}

const failText = (code: string): string => {
  switch (code) {
    case "busy":
      return t("设备正在使用中，请稍后再试");
    case "upstream":
      return t("设备暂时不能用，请找工作人员");
    case "network":
      return t("连不上服务器，请检查网络");
    case "slow":
      return t("操作过于频繁，请稍后重试");
    case "clock":
      return t("设备时间有偏差，请校正后重试");
    case "denied":
      return t("请先登录你的身份");
    default:
      return t("出了点问题，请重试");
  }
};

export function FdSelf({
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
  /** A result went into the database: the app reads it again */
  changed: () => void;
}) {
  const [st, setSt] = useState<State>({ s: "loading" });
  const [got, setGot] = useState(0);
  /* results of a test started before this visit (taken on opening, or before Start here) are not "this test's" */
  const [earlier, setEarlier] = useState(0);
  const mine = useRef(false);
  /* one more each time something starts that needs watching (a profile being made, a lease) */
  const [watch, setWatch] = useState(0);
  const [year, setYear] = useState("");
  const [month, setMonth] = useState("");
  const [gender, setGender] = useState<FdProfile["gender"] | null>(null);
  const [known, setKnown] = useState({ birth: false, gender: false });
  const alive = useRef(true);

  const onResult = useCallback(
    (r: FetchResult) => {
      if (!alive.current) return;
      if (!r.ok) {
        if (r.code === "noprofile") return setSt({ s: "form" });
        /* a network error while watching is retried by the flow; the page says so only when it can't ask at all */
        if (r.code === "network") return;
        return setSt({ s: "error", code: r.code });
      }
      if (r.taken > 0) {
        if (mine.current) setGot((n) => n + r.taken);
        else setEarlier((n) => n + r.taken);
        changed();
      }
      setSt(stateOf(r.view));
    },
    [changed],
  );

  const register = useCallback(
    async (p: FdProfile) => {
      setSt({ s: "creating" });
      const r = await deps.fd.register(device, p);
      if (!alive.current) return;
      if (!r.ok) {
        setKnown({ birth: false, gender: false });
        return setSt({ s: "form", err: r.code });
      }
      setSt(r.state === "ready" ? { s: "ready" } : { s: "creating" });
      if (r.state === "creating") setWatch((n) => n + 1);
    },
    [deps, device],
  );

  useEffect(() => {
    alive.current = true;
    let live = true;
    void (async () => {
      if (await deps.fd.saved(device)) {
        /* known here: ask once how it stands (a lease may still be open from before) */
        const r = await deps.fd.check(device);
        if (!live) return;
        if (r.ok && deps.fd.following(device, r.view)) setWatch((n) => n + 1);
        if (!r.ok && r.code === "network") return setSt({ s: "error", code: "network" });
        return onResult(r);
      }
      const p = await deps.profile.get();
      if (!live) return;
      if (p.birth) {
        setYear(p.birth.slice(0, 4));
        setMonth(String(Number(p.birth.slice(5, 7))));
      }
      if (p.gender) setGender(p.gender);
      setKnown({ birth: !!p.birth, gender: !!p.gender });
      if (p.birth && p.gender) return void register({ birth: p.birth, gender: p.gender });
      setSt({ s: "form" });
    })();
    return () => {
      live = false;
      alive.current = false;
    };
  }, [deps, device, register, onResult]);

  /* asks every few seconds while the page is visible and something moves; stops by itself */
  useEffect(() => {
    if (watch === 0) return;
    return deps.fd.follow(device, { visible: deps.visible, onVisible: deps.onVisible, onResult });
  }, [watch, deps, device, onResult]);

  /* while the device is working for this person, ask how it stands: offline means someone should come and help */
  const [offline, setOffline] = useState(false);
  const busyHere = st.s === "creating" || st.s === "opening" || st.s === "open";
  useEffect(() => {
    if (!busyHere) return setOffline(false);
    return deps.fd.followDevice(device, {
      visible: deps.visible,
      onVisible: deps.onVisible,
      onState: (x) => setOffline(x === "unavailable"),
    });
  }, [busyHere, deps, device]);

  /* the test this visit started has ended and its results came in: open the test record, as seca opens its report */
  useEffect(() => {
    if (st.s === "closed" && got > 0 && mine.current) deps.shell.go("health/fd");
  }, [st.s, got, deps]);

  const working = useRef(false);
  const [pending, setPending] = useState(false);
  const once = useCallback(
    <A extends unknown[]>(f: (...a: A) => Promise<void>) =>
      async (...a: A) => {
        if (working.current) return;
        working.current = true;
        setPending(true);
        try {
          await f(...a);
        } finally {
          working.current = false;
          if (alive.current) setPending(false);
        }
      },
    [],
  );

  const save = useCallback(async () => {
    if (!gender) return;
    const birth = `${year}-${month.padStart(2, "0")}`;
    /* only what this form asked: a profile changed meanwhile in another tab isn't overwritten */
    await deps.profile.set({ ...(known.birth ? {} : { birth }), ...(known.gender ? {} : { gender }) }).catch(() => {});
    const cur = await deps.profile.get();
    await register({ birth: cur.birth ?? birth, gender: cur.gender ?? gender });
  }, [deps, year, month, gender, known, register]);

  const begin = useCallback(async () => {
    /* ask first: someone may be on it, and then nothing is sent */
    const k = await deps.fd.kind(device);
    if (!alive.current) return;
    if (!k.ok) return setSt({ s: "ready", err: k.code === "network" ? "network" : "server" });
    if (k.kind === "forcedecks" && k.state === "in_use") return setSt({ s: "busy" });
    if (k.kind === "forcedecks" && k.state === "unavailable") return setSt({ s: "down" });
    const r = await deps.fd.start(device);
    if (!alive.current) return;
    if (r.ok) {
      mine.current = true;
      setSt({ s: "opening" });
      return setWatch((n) => n + 1);
    }
    if (r.code === "noprofile") return setSt({ s: "form" });
    if (r.code === "busy") return setSt({ s: "busy" });
    if (r.code === "upstream") return setSt({ s: "down" });
    setSt({ s: "ready", err: r.code });
  }, [deps, device]);

  const thisYear = new Date(deps.now()).getFullYear();
  const filled = (known.birth || (/^\d{4}$/.test(year) && /^\d{1,2}$/.test(month))) && (known.gender || gender !== null);

  return (
    <div className="h-page h-self">
      <TopBar title={t("VALD ForceDecks 自助检测")} back="page" onBack={back} />
      <p className="h-dev">{name}</p>
      <DevicePhoto kind="forcedecks" />
      {st.s === "loading" ? <p className="h-note">{t("正在打开…")}</p> : null}
      {offline && busyHere ? (
        <p className="h-notice-t" role="alert">
          {t("设备暂时离线，请找工作人员帮忙")}
        </p>
      ) : null}
      {st.s === "form" ? (
        <section className="h-card h-seca-form">
          <h2>{t("检测需要你的出生年月和性别")}</h2>
          {known.birth ? null : (
            <>
              <label className="h-field">
                <span>{t("出生年份")}</span>
                <select value={year} onChange={(e) => setYear(e.target.value)}>
                  <option value="">{t("请选择")}</option>
                  {Array.from({ length: thisYear - 1900 + 1 }, (_, k) => thisYear - k).map((y) => (
                    <option key={y} value={String(y)}>
                      {y}
                    </option>
                  ))}
                </select>
              </label>
              <label className="h-field">
                <span>{t("出生月份")}</span>
                <select value={month} onChange={(e) => setMonth(e.target.value)}>
                  <option value="">{t("请选择")}</option>
                  {Array.from({ length: 12 }, (_, k) => k + 1).map((m) => (
                    <option key={m} value={String(m)}>
                      {m}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          {known.gender ? null : (
            <fieldset className="h-seg">
              <legend>{t("性别")}</legend>
              {(["Male", "Female"] as const).map((g) => (
                <Button key={g} variant={gender === g ? "primary" : "secondary"} aria-pressed={gender === g} onClick={() => setGender(g)}>
                  {g === "Male" ? t("男") : t("女")}
                </Button>
              ))}
            </fieldset>
          )}
          <p className="h-note">
            {t(
              "VALD 的云端会收到你的出生年月（记为当月 1 日）、性别和一个随机编号，不含姓名。检测时屏幕上显示的名字是建档时间加 4 位随机字符，例如 20261124200002 K7Q2。",
            )}
          </p>
          {st.err ? <p className="h-notice-t">{failText(st.err)}</p> : null}
          <Button variant="primary" disabled={!filled || pending} onClick={() => void once(save)()}>
            {t("下一步")}
          </Button>
        </section>
      ) : null}
      {st.s === "creating" ? (
        <div className="h-notice h-wait" role="status">
          <span className="h-spin" aria-hidden="true" />
          <p className="h-notice-t">{t("正在设备上建档，大约半分钟…")}</p>
        </div>
      ) : null}
      {st.s === "profile_failed" ? (
        <div className="h-notice">
          <p className="h-notice-t">{t("建档没有完成，请重试")}</p>
          <Button onClick={() => void once(save)()}>{t("重试")}</Button>
        </div>
      ) : null}
      {st.s === "ready" || st.s === "busy" || st.s === "down" || st.s === "closed" ? (
        <>
          {st.s === "busy" ? <p className="h-notice-t">{t("设备正在使用中，请稍后再试")}</p> : null}
          {st.s === "down" ? <p className="h-notice-t">{t("设备暂时不能用，请找工作人员")}</p> : null}
          {st.s === "closed" ? <p className="h-notice-t">{t("检测已结束")}</p> : null}
          {st.s === "ready" && st.err ? <p className="h-notice-t">{failText(st.err)}</p> : null}
          {st.s === "ready" && !st.err ? <p className="h-note">{t("可以开始检测了")}</p> : null}
          <Button variant="primary" disabled={pending || st.s === "down"} onClick={() => void once(begin)()}>
            {pending ? t("正在开始…") : st.s === "busy" ? t("重试") : t("开始检测")}
          </Button>
        </>
      ) : null}
      {st.s === "opening" ? (
        <div className="h-notice h-wait" role="status">
          <span className="h-spin" aria-hidden="true" />
          <p className="h-notice-t">{t("正在打开检测页面…")}</p>
        </div>
      ) : null}
      {st.s === "open" ? (
        <section className="h-card">
          <h2>{t("请在设备屏幕上操作")}</h2>
          <ol className="h-steps">
            <li>{t("先不要站上 VALD ForceDecks，点 Zero Platforms")}</li>
            <li>{t("站到 VALD ForceDecks 上，保持不动")}</li>
            <li>{t("点 Start Recording，做你要做的测试动作，做完后站稳")}</li>
            <li>{t("点 Stop Recording，再点 Analyse & Save")}</li>
          </ol>
          {st.name ? <p className="h-notice-t">{t("请确认屏幕上方的名字是 {name}", { name: st.name })}</p> : null}
          <p className="h-note">{t("做哪种测试由你决定：可以在设备屏幕上选，也可以保持 Auto Detect，让设备自己识别。")}</p>
          <p className="h-note">{t("保存后，结果会自动出现在这里")}</p>
        </section>
      ) : null}
      {earlier > 0 && got === 0 ? (
        <div className="h-notice" role="status">
          <p className="h-notice-t">{t("已收到之前检测的结果")}</p>
          <Button variant="secondary" onClick={() => deps.shell.go("health/fd")}>
            {t("查看测试结果")}
          </Button>
        </div>
      ) : null}
      {got > 0 ? (
        <div className="h-notice" role="status">
          <p className="h-notice-t">{got === 1 ? t("已收到这次检测的结果") : t("已收到 {n, number} 次检测的结果", { n: got })}</p>
          <Button variant="primary" onClick={() => deps.shell.go("health/fd")}>
            {t("查看测试结果")}
          </Button>
        </div>
      ) : null}
      {st.s === "error" ? (
        <div className="h-notice">
          <p className="h-notice-t">{failText(st.code)}</p>
          <Button onClick={() => setSt({ s: "ready" })}>{t("重试")}</Button>
        </div>
      ) : null}
    </div>
  );
}
