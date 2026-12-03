import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Deps } from "./deps.ts";
import { DevicePhoto } from "./device-photo.tsx";
import { failText } from "./identity.tsx";
import { Confirm, TopBar } from "./parts.tsx";
import { ethnicityLabel } from "./personal.tsx";
import { isComplete } from "./profile.ts";
import { ETHNICITIES, type Ethnicity, POLL_MS, type Profile, WAIT_MS } from "./seca-self-flow.ts";

const t = domain("health");

function SecaSteps() {
  return (
    <>
      <p className="h-notice-t">{t("测量前必须脱掉袜子，光脚站上设备")}</p>
      <ol className="h-steps">
        <li>{t("点「开始检测」，然后站上设备")}</li>
        <li>{t("约十几秒后，设备屏幕中会出现 BIA 字样，这时点击屏幕右下角的对勾")}</li>
        <li>{t("屏幕提示「Authorized personnel only」时，点右下角的对勾")}</li>
        <li>{t("在「Date of birth」页面输入你的出生日期，点下方的对勾确认，设备开始提交数据（Submitting data）")}</li>
        <li>{t("提交完成后约 30 秒内，报告会出现在这里；没有出现的话，请刷新页面")}</li>
      </ol>
    </>
  );
}

type State =
  | { s: "loading" }
  | { s: "form"; err?: string }
  | { s: "registering" }
  | { s: "ready"; note?: "timeout" | "replaced" | "failed" | "error"; err?: string }
  | { s: "confirm"; queue: number }
  | { s: "waiting"; since: number; unsaved?: boolean };

export function SecaSelf({ deps, device, back, changed }: { deps: Deps; device: string; back: () => void; changed: () => void }) {
  const [st, setSt] = useState<State>({ s: "loading" });
  const [year, setYear] = useState("");
  const [month, setMonth] = useState("");
  const [gender, setGender] = useState<Profile["gender"] | null>(null);
  const [eth, setEth] = useState<Ethnicity | null>(null);
  const [known, setKnown] = useState({ birth: false, gender: false });
  const [now, setNow] = useState(deps.now());
  const alive = useRef(true);
  const register = useCallback(
    async (p: Profile) => {
      setSt({ s: "registering" });
      const r = await deps.seca.register(p);
      if (!alive.current) return;
      if (r.ok) return setSt({ s: "ready" });
      setKnown({ birth: false, gender: false });
      setSt({ s: "form", err: r.code });
    },
    [deps],
  );

  useEffect(() => {
    alive.current = true;
    let live = true;
    void (async () => {
      if (await deps.seca.idp()) {
        const since = await deps.seca.pending().catch(() => null);
        return live && setSt(since === null ? { s: "ready" } : { s: "waiting", since });
      }
      const p = await deps.profile.get();
      if (!live) return;
      if (p.birth) {
        setYear(p.birth.slice(0, 4));
        setMonth(String(Number(p.birth.slice(5, 7))));
      }
      if (p.gender) setGender(p.gender);
      if (p.ethnicity) setEth(p.ethnicity);
      setKnown({ birth: !!p.birth, gender: !!p.gender });
      if (isComplete(p)) return void register(p);
      setSt({ s: "form" });
    })();
    return () => {
      live = false;
      alive.current = false;
    };
  }, [deps, register]);

  const waiting = st.s === "waiting" ? st.since : null;
  useEffect(() => {
    if (waiting === null) return;
    let stop = false;
    let got = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    const once = async () => {
      if (running) return;
      running = true;
      const r = await deps.seca.poll().catch((): { state: "error" } => ({ state: "error" }));
      running = false;
      if (stop) return;
      setNow(deps.now());
      if (r.state === "ready") {
        changed();
        return deps.shell.go("health/seca");
      }
      if (r.state === "unsaved") {
        got = true;
        setSt({ s: "waiting", since: waiting, unsaved: true });
        timer = setTimeout(() => void once(), POLL_MS);
        return;
      }
      if (r.state === "waiting" || r.state === "error") {
        if (!got && deps.now() - waiting > WAIT_MS) return setSt({ s: "ready", note: "timeout" });
        timer = setTimeout(() => void once(), POLL_MS);
        return;
      }
      setSt(r.state === "cancelled" ? { s: "ready" } : { s: "ready", note: r.state === "none" ? "failed" : r.state });
    };
    void once();
    const off = deps.onVisible(() => {
      clearTimeout(timer);
      void once();
    });
    return () => {
      stop = true;
      clearTimeout(timer);
      off();
    };
  }, [waiting, deps, changed]);

  const save = useCallback(async () => {
    if (!gender || !eth) return;
    const patch = {
      ethnicity: eth,
      ...(known.birth ? {} : { birth: `${year}-${month.padStart(2, "0")}` }),
      ...(known.gender ? {} : { gender }),
    };
    await deps.profile.set(patch).catch(() => {});
    const cur = await deps.profile.get();
    const p = { birth: cur.birth ?? `${year}-${month.padStart(2, "0")}`, gender: cur.gender ?? gender, ethnicity: eth };
    await register(p);
  }, [deps, year, month, gender, eth, register, known]);

  const working = useRef(false);
  const [pending, setPending] = useState(false);
  const testing = pending || st.s === "waiting";
  useEffect(() => (testing ? deps.db.pin() : undefined), [testing, deps]);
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
  const go = useCallback(async () => {
    const r = await deps.seca.start(device);
    if (!alive.current) return;
    if (!r.ok) return setSt(r.code === "noprofile" ? { s: "form" } : { s: "ready", err: r.code });
    setSt({ s: "waiting", since: deps.now() });
  }, [deps, device]);

  const begin = useCallback(async () => {
    const w = await deps.seca.shouldWarn();
    if (!alive.current) return;
    if (w.warn) setSt({ s: "confirm", queue: w.queue });
    else await go();
  }, [deps, go]);

  const cancel = useCallback(async () => {
    setSt({ s: "ready" });
    await deps.seca.cancel();
  }, [deps]);

  const thisYear = new Date(deps.now()).getFullYear();
  const ready = /^\d{4}$/.test(year) && /^\d{1,2}$/.test(month) && gender !== null && eth !== null;
  const mins = st.s === "waiting" ? Math.max(0, Math.floor((now - st.since) / 60_000)) : 0;

  return (
    <div className="h-page h-self">
      <TopBar title={t("身体成分检测")} back="page" onBack={back} />
      <p className="h-dev">seca mBCA Pro</p>
      <DevicePhoto kind="seca" />
      {st.s === "loading" ? <p className="h-note">{t("正在打开…")}</p> : null}
      {st.s === "registering" ? (
        <div className="h-notice h-wait" role="status">
          <span className="h-spin" aria-hidden="true" />
          <p className="h-notice-t">{t("正在登记，请稍候…")}</p>
          <p className="h-note">{t("首次使用需要在设备上登记资料，通常十几秒")}</p>
        </div>
      ) : null}
      {st.s === "form" ? (
        <section className="h-card h-seca-form">
          <h2>{t("测量前请填写")}</h2>
          <p className="h-note">{t("用于计算身体成分，只需填写一次")}</p>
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
          <fieldset className="h-seg">
            <legend>{t("种族")}</legend>
            {ETHNICITIES.map((e) => (
              <Button key={e} variant={eth === e ? "primary" : "secondary"} aria-pressed={eth === e} onClick={() => setEth(e)}>
                {ethnicityLabel(e)}
              </Button>
            ))}
          </fieldset>
          {st.err ? <p className="h-notice-t">{failText(st.err)}</p> : null}
          <Button variant="primary" disabled={!ready || pending} onClick={() => void once(save)()}>
            {t("保存")}
          </Button>
        </section>
      ) : null}
      {st.s === "ready" || st.s === "confirm" ? (
        <>
          {st.s === "ready" && st.note === "timeout" ? <p className="h-notice-t">{t("没有等到新的测量")}</p> : null}
          {st.s === "ready" && st.note === "replaced" ? <p className="h-notice-t">{t("你在别处重新开始了检测，这次等待已结束")}</p> : null}
          {st.s === "ready" && (st.note === "failed" || st.note === "error") ? (
            <p className="h-notice-t">{t("未能取到这次的结果")}</p>
          ) : null}
          {st.s === "ready" && st.err ? <p className="h-notice-t">{failText(st.err)}</p> : null}
          <Button variant="primary" disabled={pending} onClick={() => void once(begin)()}>
            {pending ? t("正在开始…") : t("开始检测")}
          </Button>
        </>
      ) : null}
      <Confirm
        open={st.s === "confirm"}
        onOpenChange={(o) => !o && st.s === "confirm" && setSt({ s: "ready" })}
        title={t("开始检测？")}
        description={
          st.s === "confirm" && st.queue > 0
            ? `${t("上一位可能仍在测量，请确认设备上无人后再开始")} ${t("前面还有 {n, number} 人在等结果，请按顺序测量", { n: st.queue })}`
            : t("上一位可能仍在测量，请确认设备上无人后再开始")
        }
        cancelLabel={t("取消")}
        actionLabel={t("继续")}
        onAction={() => void once(go)()}
      />
      {st.s === "waiting" && st.unsaved ? (
        <div className="h-notice h-wait" role="status">
          <span className="h-spin" aria-hidden="true" />
          <p className="h-notice-t">{t("数据已收到，还没存入本机，正在重试…")}</p>
          <p className="h-note">{t("不要关掉这个页面")}</p>
        </div>
      ) : null}
      {st.s === "waiting" && !st.unsaved ? (
        <div className="h-notice">
          <p className="h-notice-t">{t("请站上设备，按下面的步骤操作")}</p>
          <SecaSteps />
          <p className="h-note">{t("正在等待结果，已等 {n, number} 分钟（最多 10 分钟）", { n: mins })}</p>
          <Button variant="secondary" onClick={() => void cancel()}>
            {t("取消等待")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
