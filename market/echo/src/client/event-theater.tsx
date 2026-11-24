import { type CSSProperties, type KeyboardEvent, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { EchoEvent, EchoPoint, EchoTheatre } from "../model.ts";
import type { EchoProps, T } from "./face.ts";
import { GEO, geometry } from "./lib/theatre.ts";
import { dayName, metricsOf, pct, platformNames, rowNames, Tag, wedgeNames, whoNames } from "./parts.tsx";

const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function Theater({
  m,
  picked,
  setSel,
  pending,
  t,
}: {
  readonly m: EchoTheatre;
  readonly picked: EchoPoint | null;
  readonly setSel: (id: string) => void;
  readonly pending: number;
  readonly t: T;
}): ReactNode {
  const box = useRef<HTMLDivElement>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const [wd, setWd] = useState(820);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = (): void => setWd(el.clientWidth || 820);
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const g = wd >= 600 ? GEO.big : GEO.phone;
  const geo = useMemo(() => geometry(m.pts, m.seats, g, { unheard: !m.heard, pending }), [m, g, pending]);
  const k = Math.min(1.25, wd / g.w);
  const names = wedgeNames(t);
  const rows = rowNames(t);
  const who = whoNames(t);
  const pf = platformNames(t);
  const order = useMemo(
    () =>
      geo.dots
        .slice()
        .sort((a, b) => a.x - b.x || b.y - a.y)
        .map((d) => d.p.id),
    [geo],
  );
  const tab = picked && order.includes(picked.id) ? picked.id : order[0];
  const walk = (x: KeyboardEvent<HTMLDivElement>): void => {
    const i = order.indexOf((x.target as HTMLElement).dataset.id ?? "");
    if (i < 0) return;
    const j =
      x.key === "ArrowRight" || x.key === "ArrowDown"
        ? i + 1
        : x.key === "ArrowLeft" || x.key === "ArrowUp"
          ? i - 1
          : x.key === "Home"
            ? 0
            : x.key === "End"
              ? order.length - 1
              : -2;
    if (j === -2) return;
    x.preventDefault();
    const id = order[Math.max(0, Math.min(order.length - 1, j))] ?? "";
    setSel(id);
    buttons.current.get(id)?.focus();
  };
  return (
    <div className="ec-stage" ref={box} style={{ height: g.h * k }}>
      {/* biome-ignore lint/a11y/useSemanticElements: a group of dots, each a button, walked with the arrows (V0.2's) */}
      <div
        className={`ec-th ${g === GEO.big ? "big" : "small"}`}
        style={{ width: g.w, height: g.h, transform: `scale(${k})` }}
        role="group"
        aria-label={t("本场提及分布：由内向外按时间排列，扇区表示平台")}
        onKeyDown={walk}
      >
        <span className="ec-rings" style={{ height: g.cy }}>
          <i className="ec-floor" style={{ left: g.cx - g.stage, top: g.cy - g.stage, width: 2 * g.stage, height: 2 * g.stage }} />
          {geo.rows.map((r, i) => (
            <i
              key={r}
              className={`ec-ring${i === pending ? " pending" : ""}`}
              style={{ left: g.cx - r, top: g.cy - r, width: 2 * r, height: 2 * r }}
            />
          ))}
        </span>
        {geo.seps.map((deg) => (
          <i
            key={deg}
            className="ec-sep"
            style={{ left: g.cx, top: g.cy, width: g.sepOut, "--in": `${g.sepIn}px`, transform: `rotate(${-deg}deg)` } as CSSProperties}
          />
        ))}
        <i className="ec-base" style={{ top: g.cy }} />
        {geo.seats.map((s) => (
          <i
            key={`${s.x},${s.y}`}
            className={`ec-seat${s.on ? " on" : ""}`}
            style={{ left: s.x - g.seatD / 2, top: s.y - g.seatD / 2, width: g.seatD, height: g.seatD }}
          />
        ))}
        {geo.dots.map((d) => (
          <button
            key={d.p.id}
            ref={(el) => {
              if (el) buttons.current.set(d.p.id, el);
              else buttons.current.delete(d.p.id);
            }}
            type="button"
            className={`ec-dot ${d.p.who}${picked?.id === d.p.id ? " on" : ""}`}
            data-id={d.p.id}
            tabIndex={d.p.id === tab ? 0 : -1}
            style={{ left: d.x - d.d / 2, top: d.y - d.d / 2, width: d.d, height: d.d }}
            onClick={() => setSel(d.p.id)}
            aria-label={[pf[d.p.pf] || names[d.p.w], dayName(t, d.p.day), who[d.p.who]].filter(Boolean).join(" · ")}
          />
        ))}
        {geo.labels.map((l) => (
          <span key={l.k} className="ec-wl" style={{ left: l.x, top: l.y }}>
            {names[l.k]}
          </span>
        ))}
        {g.labelR
          ? geo.rows.map((r, i) => (
              <span key={`r${r}`} className="ec-rl" style={{ left: g.cx - r, top: g.cy + 5 }}>
                {g === GEO.big ? rows[i] : [t("前"), t("当天"), "1–3", "4–7", t("后")][i]}
              </span>
            ))
          : null}
        <span className="ec-stage-n" style={{ left: g.cx, top: g.cy + 8 }}>
          {m.seats.all ? t("签到人数 {n} · 缺席 {m}", { n: m.seats.came, m: m.seats.absent }) : t("暂无报名")}
        </span>
      </div>
    </div>
  );
}

export function Legend({ t }: { readonly t: T }): ReactNode {
  const who = whoNames(t);
  return (
    <div className="ec-legend">
      <span>
        <i className="ec-seat on" />
        {t("已签到")}
      </span>
      {["city", "own", "person", "org", "unsure"].map((k) => (
        <span key={k}>
          <i className={`ec-dot ${k}`} />
          {who[k]}
        </span>
      ))}
      <span className="grow" />
      <span>
        {t("互动")}
        <i className="ec-sz s" />
        {t("<100")}
        <i className="ec-sz m" />
        {t("100–999")}
        <i className="ec-sz l" />
        {t("≥1000")}
      </span>
    </div>
  );
}

/** The post picked: its text with what the verdict rests on marked; one not sure is judged here; a verdict is undone here. */
export function Pan({
  e,
  p,
  useName,
  verdict,
  toast,
  t,
}: Pick<EchoProps, "useName" | "verdict" | "toast" | "t"> & { readonly e: EchoEvent; readonly p: EchoPoint | null }): ReactNode {
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLElement>(null);
  // On a narrow screen the text is under the theatre: a dot picked scrolls it in.
  const pickedId = p?.id;
  useEffect(() => {
    if (pickedId && box.current && box.current.getBoundingClientRect().top > window.innerHeight - 80)
      box.current.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [pickedId]);
  if (!p)
    return (
      <aside className="ec-pan">
        <p className="ec-none-s">{t("选择一个点查看原文")}</p>
      </aside>
    );
  if (p.city) return <CityPan p={p} useName={useName} t={t} />;
  const pf = platformNames(t);
  const who = whoNames(t);
  const go = (v: "y" | "n" | "") => async (): Promise<void> => {
    setBusy(true);
    try {
      await verdict(e.id, [p.id], v);
    } catch (x) {
      toast(said(x), true);
    }
    setBusy(false);
  };
  const text = p.text || p.title || "";
  const i = p.span ? text.indexOf(p.span) : -1;
  const src = p.human ? t("人工确认") : p.ai === "u" ? "" : t("AI 判定");
  const metrics = metricsOf(t, p);
  return (
    <aside className="ec-pan" ref={box}>
      <div className="ec-pan-h">
        <b>{pf[p.pf] || p.pf}</b>
        <span>{[dayName(t, p.day), p.own ? t("主办发布") : p.org ? p.author || who.org : t("个人")].filter(Boolean).join(" · ")}</span>
      </div>
      {text ? (
        <p className="ec-pan-t">
          {i >= 0 && p.span ? (
            <>
              {text.slice(0, i)}
              <mark>{p.span}</mark>
              {text.slice(i + p.span.length)}
            </>
          ) : (
            text
          )}
        </p>
      ) : null}
      {metrics ? <span className="ec-pan-m">{metrics}</span> : null}
      {p.via ? (
        <span className="ec-meta">
          {p.via === "hand"
            ? t("手动添加")
            : p.q
              ? t("{src} · 检索词「{q}」", { src: pf[p.via] || pf[p.pf] || p.via, q: p.q })
              : pf[p.via] || p.via}
        </span>
      ) : null}
      {p.who === "unsure" ? (
        <div className="ec-pan-q">
          <Tag tone="warn">{p.on ? t("待确认 · 依据：{on}", { on: p.on }) : t("待确认")}</Tag>
          <div className="ec-two-b">
            <button type="button" className="ec-btn" disabled={busy} onClick={go("n")}>
              {t("不相关")}
            </button>
            <button type="button" className="ec-btn primary" disabled={busy} onClick={go("y")}>
              {t("相关")}
            </button>
          </div>
        </div>
      ) : (
        <div className="ec-tags">
          {src ? <Tag tone={p.human ? "ok" : "ai"}>{src}</Tag> : null}
          {p.on ? <Tag tone="line">{t("依据：{on}", { on: p.on })}</Tag> : null}
          {!p.human && typeof p.sc === "number" ? <Tag tone="line">{t("把握度 {p}", { p: pct(p.sc) })}</Tag> : null}
        </div>
      )}
      <span className="grow" />
      <div className="ec-pan-f">
        {p.url ? (
          <a href={p.url} target="_blank" rel="noopener noreferrer">
            {t("原帖 ↗")}
          </a>
        ) : null}
        {p.who !== "unsure" ? (
          <button type="button" className="ec-link" disabled={busy} onClick={go(p.human ? "" : "n")}>
            {p.human ? t("撤回确认") : t("与本场无关")}
          </button>
        ) : null}
      </div>
    </aside>
  );
}

/** An echo in the city, picked: who took the event's material further. */
function CityPan({ p, useName, t }: Pick<EchoProps, "useName" | "t"> & { readonly p: EchoPoint }): ReactNode {
  const name = useName(p.by ?? "");
  const what =
    p.kind === "connect"
      ? t("{name} 将本场的一件素材添加到自己的专题", { name })
      : p.kind === "comment"
        ? t("{name} 评论了本场的一件素材", { name })
        : t("本场已收入专题");
  return (
    <aside className="ec-pan">
      <div className="ec-pan-h">
        <b>{t("城内")}</b>
        <span>{dayName(t, p.day)}</span>
      </div>
      <p>{what}</p>
      <span className="grow" />
      <div className="ec-pan-f">
        <a href={p.href}>{t("前往档案馆 ›")}</a>
      </div>
    </aside>
  );
}
